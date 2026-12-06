import { Resolver, type LookupAddress } from "node:dns";
import type { LookupFunction } from "node:net";

/**
 * Why this exists: Node's default dns.lookup() calls the system resolver
 * (getaddrinfo) on a worker thread. Such a lookup cannot be cancelled, and
 * Node waits for it before the process can exit, even after process.exit().
 * When a container is stopped, Docker's DNS can take seconds to answer for
 * its name, so the API could not exit in time.
 *
 * This lookup uses Node's asynchronous DNS client (dns.Resolver) instead,
 * whose queries can be cancelled and never delay exit. It is used by the
 * Redis connector and the PostgreSQL socket.
 */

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
