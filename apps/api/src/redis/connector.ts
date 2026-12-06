import { Resolver, type LookupAddress } from "node:dns";
import { createConnection, type LookupFunction, type Socket } from "node:net";
import { AbstractConnector } from "ioredis";

/**
 * Why this exists: ioredis connects with Node's default dns.lookup(), which
 * calls the system resolver (getaddrinfo) on a worker thread. Such a lookup
 * cannot be cancelled, and Node waits for it before the process can exit,
 * even after process.exit(). When the Redis container is stopped, Docker's
 * DNS takes seconds to answer for its name, so the API could not exit in time.
 *
 * This connector resolves the name with Node's asynchronous DNS client
 * (dns.Resolver), whose queries can be cancelled and never delay exit.
 */

const CONNECTION_CLOSED_MESSAGE = "Connection is closed.";
const DEFAULT_DISCONNECT_TIMEOUT_MS = 2_000;
const DEFAULT_RESOLVE_TIMEOUT_MS = 2_000;

export interface CancellableLookup {
  lookup: LookupFunction;
  /** Cancels every query still pending; their callbacks receive ECANCELLED. */
  cancel: () => void;
}

export interface CancellableLookupOptions {
  timeoutMs?: number;
  /** DNS servers to ask instead of the system's (/etc/resolv.conf); for tests. */
  servers?: readonly string[];
}

function lookupFamily(family: LookupOptionsFamily): 0 | 4 | 6 {
  if (family === 4 || family === "IPv4") {
    return 4;
  }

  return family === 6 || family === "IPv6" ? 6 : 0;
}

type LookupOptionsFamily = Parameters<LookupFunction>[1]["family"];

/**
 * Creates a lookup function for net.connect that queries DNS with its own
 * resolver (A records, then AAAA if there are none). Results are never
 * cached: every call asks DNS again. "localhost" is answered directly,
 * because this resolver does not read /etc/hosts. Node itself never calls a
 * lookup function for IP addresses, so those connect without any DNS query.
 */
export function createCancellableLookup({
  timeoutMs = DEFAULT_RESOLVE_TIMEOUT_MS,
  servers,
}: CancellableLookupOptions = {}): CancellableLookup {
  const resolver = new Resolver({ timeout: timeoutMs, tries: 1 });

  if (servers) {
    resolver.setServers([...servers]);
  }

  const resolveAddresses = (hostname: string, family: 0 | 4 | 6, done: Done): void => {
    if (hostname.toLowerCase() === "localhost") {
      done(
        null,
        family === 6 ? [{ address: "::1", family: 6 }] : [{ address: "127.0.0.1", family: 4 }],
      );
      return;
    }

    const resolve6 = () =>
      resolver.resolve6(hostname, (error, addresses) =>
        done(
          error,
          addresses?.map((address) => ({ address, family: 6 })),
        ),
      );

    if (family === 6) {
      resolve6();
      return;
    }

    resolver.resolve4(hostname, (error, addresses) => {
      if (family === 0 && error && (error.code === "ENODATA" || error.code === "ENOTFOUND")) {
        resolve6();
        return;
      }

      done(
        error,
        addresses?.map((address) => ({ address, family: 4 })),
      );
    });
  };

  const lookup: LookupFunction = (hostname, options, callback) => {
    resolveAddresses(hostname, lookupFamily(options.family), (error, addresses) => {
      const first = addresses?.[0];

      if (error || !addresses || !first) {
        callback(error ?? notFound(hostname), options.all ? [] : "");
        return;
      }

      if (options.all) {
        callback(null, addresses);
      } else {
        callback(null, first.address, first.family);
      }
    });
  };

  return { lookup, cancel: () => resolver.cancel() };
}

type Done = (error: NodeJS.ErrnoException | null, addresses?: LookupAddress[]) => void;

function notFound(hostname: string): NodeJS.ErrnoException {
  return Object.assign(new Error("DNS lookup found no address for " + hostname), {
    code: "ENOTFOUND",
  });
}

interface ConnectorOptions {
  host?: string;
  port?: number;
  connectTimeout?: number;
  disconnectTimeout?: number;
}

/**
 * Builds an ioredis connector class (passed as the `Connector` option). Like
 * ioredis's own standalone connector, connect() hands ioredis a socket that is
 * still connecting; ioredis then applies its connect timeout, events, and
 * reconnects. DNS errors arrive as socket errors, so they are retried like
 * any other connection error rather than ending the client.
 *
 * Each connection attempt gets a new resolver and asks DNS again, so a
 * changed container IP is picked up on the next reconnect. Pending queries
 * are cancelled when the socket closes (for example on connect timeout) and
 * when ioredis disconnects.
 */
export function createCancellableDnsConnector(lookupOptions: CancellableLookupOptions = {}) {
  return class CancellableDnsConnector extends AbstractConnector {
    private readonly host: string;
    private readonly port: number;
    private readonly resolveTimeoutMs: number;
    private cancelPendingLookup: (() => void) | undefined;

    constructor(options: unknown) {
      const { host, port, connectTimeout, disconnectTimeout } = options as ConnectorOptions;
      super(disconnectTimeout ?? DEFAULT_DISCONNECT_TIMEOUT_MS);
      this.host = host ?? "localhost";
      this.port = port ?? 6379;
      this.resolveTimeoutMs = connectTimeout || DEFAULT_RESOLVE_TIMEOUT_MS;
    }

    connect(): Promise<Socket> {
      this.connecting = true;

      return new Promise((resolve, reject) => {
        // Same timing as ioredis's standalone connector: create the socket on
        // the next tick, and give up if disconnect() was called before that.
        process.nextTick(() => {
          if (!this.connecting) {
            reject(new Error(CONNECTION_CLOSED_MESSAGE));
            return;
          }

          const { lookup, cancel } = createCancellableLookup({
            ...lookupOptions,
            timeoutMs: lookupOptions.timeoutMs ?? this.resolveTimeoutMs,
          });
          let stream: Socket;

          try {
            stream = createConnection({ host: this.host, port: this.port, lookup });
          } catch (error) {
            cancel();
            reject(error);
            return;
          }

          this.cancelPendingLookup = cancel;
          stream.once("error", (error) => {
            this.firstError = error;
          });
          stream.once("close", () => {
            cancel();
            if (this.cancelPendingLookup === cancel) {
              this.cancelPendingLookup = undefined;
            }
          });
          this.stream = stream;
          resolve(stream);
        });
      });
    }

    override disconnect(): void {
      super.disconnect();
      // A socket still waiting for DNS: cancelling makes it fail with
      // ECANCELLED and close at once, instead of after the DNS timeout.
      this.cancelPendingLookup?.();
    }
  };
}
