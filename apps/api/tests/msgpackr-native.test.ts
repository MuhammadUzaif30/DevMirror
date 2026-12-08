import { describe, expect, it } from "vitest";

// vitest.config.ts sets MSGPACKR_NATIVE_ACCELERATION_DISABLED for every test
// run (host, GitHub's runner, the worker container). msgpackr is BullMQ's
// serializer; this checks that the setting really keeps its optional native
// addon off, not just that the variable is present.
describe("msgpackr native acceleration", () => {
  it("is disabled in every test run", async () => {
    expect(process.env.MSGPACKR_NATIVE_ACCELERATION_DISABLED).toBe("true");

    const msgpackr = await import("msgpackr");
    expect(msgpackr.isNativeAccelerationEnabled).toBe(false);
  });
});
