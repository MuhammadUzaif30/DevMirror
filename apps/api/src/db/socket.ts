import { Socket, type LookupFunction, type SocketConnectOpts } from "node:net";
import { POSTGRES_DNS_TIMEOUT_MS } from "../config/timeouts.js";
import {
  createCancellableLookup,
  type CancellableLookupOptions,
} from "../net/cancellable-lookup.js";

export interface CancellableDnsSocketOptions extends CancellableLookupOptions {
  /** Where the lookup log lines go; defaults to console. */
  log?: Pick<Console, "info">;
}

// Numbers each connection that needs a DNS lookup, so the "started" and
// "cancelled" log lines of one connection can be matched. Process-wide.
let nextConnectionNumber = 1;

/**
 * The socket the PostgreSQL client (pg) connects through, passed to it with
 * pg's public `stream` option. pg creates one per connection and calls
 * connect(port, host) on it, or connect(path) for a Unix socket.
 *
 * With a plain socket, Node resolves the host with the system resolver
 * (getaddrinfo), which cannot be cancelled and keeps the process alive, even
 * after process.exit(), until it finishes: seconds while the PostgreSQL
 * container is stopped. This socket resolves the host with the cancellable
 * lookup instead, whose queries never delay process.exit():
 *
 * - every connection asks DNS again, so a changed container IP is followed;
 * - its pending query is cancelled when the socket closes, for example when
 *   pg's connection timeout destroys it or the pool closes it, so it does not
 *   keep the process alive either;
 * - IP addresses and Unix-socket paths connect without any DNS query;
 * - TLS settings are not affected: when TLS is enabled, pg wraps this socket
 *   and checks the certificate against the configured host name.
 *
 * Two log lines, without host name or address, record a lookup: "started"
 * when it begins and "cancelled" when the socket closes before it finished.
 *
 * Unlike the system resolver, the lookup does not read /etc/hosts, except
 * for "localhost".
 */
export class CancellableDnsSocket extends Socket {
  readonly #lookupOptions: CancellableLookupOptions;
  readonly #log: Pick<Console, "info">;

  constructor({ log = console, ...lookupOptions }: CancellableDnsSocketOptions = {}) {
    super();
    this.#lookupOptions = lookupOptions;
    this.#log = log;
  }

  override connect(options: SocketConnectOpts, connectionListener?: () => void): this;
  override connect(port: number, host: string, connectionListener?: () => void): this;
  override connect(port: number, connectionListener?: () => void): this;
  override connect(path: string, connectionListener?: () => void): this;
  override connect(...args: unknown[]): this {
    const [port, host, connectionListener] = args;

    // pg's TCP call: connect(port, host). Every other form (options object,
    // Unix-socket path) is passed through unchanged.
    if (typeof port === "number" && typeof host === "string") {
      const { lookup, cancel } = createCancellableLookup(this.#lookupOptions);
      const log = this.#log;
      let connectionNumber: number | undefined;
      let lookupPending = false;

      // Node calls this only for host names, never for IP addresses.
      const trackedLookup: LookupFunction = (hostname, options, callback) => {
        connectionNumber ??= nextConnectionNumber++;
        lookupPending = true;
        log.info(`PostgreSQL DNS lookup started (connection ${connectionNumber}).`);
        lookup(hostname, options, (error, address, family) => {
          lookupPending = false;
          callback(error, address, family);
        });
      };

      this.once("close", () => {
        if (lookupPending) {
          lookupPending = false;
          log.info(
            `PostgreSQL DNS lookup cancelled (connection ${connectionNumber}): ` +
              "the connection closed before it finished.",
          );
        }
        cancel();
      });

      return super.connect(
        { port, host, lookup: trackedLookup },
        typeof connectionListener === "function" ? (connectionListener as () => void) : undefined,
      );
    }

    return super.connect(...(args as [SocketConnectOpts, (() => void)?]));
  }
}

/**
 * Returns pg's `stream` option: a new CancellableDnsSocket for every
 * connection, each with its own DNS resolver. The resolver's own timeout is
 * POSTGRES_DNS_TIMEOUT_MS (3 s), longer than pg's connection timeout (2 s):
 * pg's timeout closes the socket first, which cancels a pending query, so a
 * DNS query never outlives the connection timeout.
 */
export function createPostgresSocketFactory(
  options: CancellableDnsSocketOptions = {},
): () => CancellableDnsSocket {
  const socketOptions = { timeoutMs: POSTGRES_DNS_TIMEOUT_MS, ...options };

  return () => new CancellableDnsSocket(socketOptions);
}
