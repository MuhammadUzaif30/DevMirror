import { createConnection, type Socket } from "node:net";
import { AbstractConnector } from "ioredis";
import {
  createCancellableLookup,
  type CancellableLookupOptions,
} from "../net/cancellable-lookup.js";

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
