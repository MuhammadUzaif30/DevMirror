import { describe, expect, it, vi } from "vitest";
import { POSTGRES_READINESS_QUERY_TIMEOUT_MS } from "../src/config/timeouts.js";
import { createPostgresProbe } from "../src/db/readiness.js";

describe("createPostgresProbe", () => {
  it("runs SELECT 1 with a client-side query timeout", async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const probe = createPostgresProbe({ query } as never);

    await probe();

    expect(query).toHaveBeenCalledWith({
      text: "SELECT 1",
      query_timeout: POSTGRES_READINESS_QUERY_TIMEOUT_MS,
    });
  });

  it("propagates query failures so readiness reports unavailable", async () => {
    const query = vi.fn(async () => {
      throw new Error("Query read timeout");
    });
    const probe = createPostgresProbe({ query } as never, 10);

    await expect(probe()).rejects.toThrow("Query read timeout");
  });
});
