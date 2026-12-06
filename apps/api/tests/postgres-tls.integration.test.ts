import { promises as dnsPromises, Resolver } from "node:dns";
import { Client, type ClientConfig } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPostgresSocketFactory } from "../src/db/socket.js";

// Runs only in CI's isolated Compose project (inside the api container),
// against a throwaway PostgreSQL that accepts TLS with a certificate created
// for that run. The certificate is valid only for the host name in
// DEVMIRROR_POSTGRES_TLS_HOST; the same server is also reachable as
// DEVMIRROR_POSTGRES_TLS_WRONG_HOST, a name the certificate does not cover.
// Only the CA certificate (public) is passed in; its private key and the
// server's key stay on the CI runner.
const shouldRun = process.env.DEVMIRROR_RUN_POSTGRES_TLS_INTEGRATION === "1";

function requiredVariable(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`${name} is required for the PostgreSQL TLS integration test.`);
  }

  return value;
}

/** How a connection attempt ended: TLS in use, or the error code. */
async function outcome(config: ClientConfig): Promise<string> {
  const client = new Client({ user: "postgres", database: "postgres", port: 5432, ...config });
  client.on("error", () => undefined);

  try {
    await client.connect();
    const result = await client.query<{ ssl: boolean }>(
      "SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()",
    );
    return result.rows[0]?.ssl ? "connected with TLS" : "connected without TLS";
  } catch (error) {
    return "error " + ((error as NodeJS.ErrnoException).code ?? (error as Error).message);
  } finally {
    await client.end().catch(() => undefined);
  }
}

describe.skipIf(!shouldRun)("PostgreSQL TLS through CancellableDnsSocket", () => {
  const host = shouldRun ? requiredVariable("DEVMIRROR_POSTGRES_TLS_HOST") : "";
  const wrongHost = shouldRun ? requiredVariable("DEVMIRROR_POSTGRES_TLS_WRONG_HOST") : "";
  const ca = shouldRun
    ? Buffer.from(requiredVariable("DEVMIRROR_POSTGRES_TLS_CA_BASE64"), "base64").toString("utf8")
    : "";
  const verifyFull = { ca, rejectUnauthorized: true };
  const stream = createPostgresSocketFactory();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("verifies the certificate against the host name and uses TLS", async () => {
    // A pass-through spy: shows that the host name went through the socket's
    // own DNS lookup.
    const resolve4 = vi.spyOn(Resolver.prototype, "resolve4");

    expect(await outcome({ host, ssl: verifyFull, stream })).toBe("connected with TLS");
    expect(resolve4.mock.calls.map((call) => call[0])).toContain(host);
  });

  it("supports PostgreSQL's direct TLS negotiation", async () => {
    expect(await outcome({ host, ssl: verifyFull, sslnegotiation: "direct", stream })).toBe(
      "connected with TLS",
    );
  });

  it("rejects a host name the certificate does not cover", async () => {
    expect(await outcome({ host: wrongHost, ssl: verifyFull, stream })).toBe(
      "error ERR_TLS_CERT_ALTNAME_INVALID",
    );
  });

  it("rejects the server's IP address, which the certificate does not cover", async () => {
    const [address] = await dnsPromises.resolve4(host);
    expect(address).toBeDefined();

    expect(await outcome({ host: address as string, ssl: verifyFull, stream })).toBe(
      "error ERR_TLS_CERT_ALTNAME_INVALID",
    );
  });

  it("rejects a certificate from a CA it was not given", async () => {
    // The server sends only its own certificate, so Node cannot find the
    // issuer among its trusted CAs and rejects the certificate.
    expect(await outcome({ host, ssl: { rejectUnauthorized: true }, stream })).toBe(
      "error UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    );
  });

  it("behaves exactly like pg's own socket in every case above", async () => {
    const cases: ClientConfig[] = [
      { host, ssl: verifyFull },
      { host, ssl: verifyFull, sslnegotiation: "direct" },
      { host: wrongHost, ssl: verifyFull },
      { host, ssl: { rejectUnauthorized: true } },
    ];

    for (const config of cases) {
      expect(await outcome({ ...config, stream })).toBe(await outcome(config));
    }
  });
});
