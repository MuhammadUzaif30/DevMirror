import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["apps/**/*.{test,spec}.{ts,tsx}"],
    fileParallelism: false,
    maxWorkers: 1,
    restoreMocks: true,
    clearMocks: true,
    // Every test run (host, GitHub's runner, the worker container) keeps
    // msgpackr, a BullMQ dependency, on its JavaScript code instead of the
    // optional native addon, as the worker service does (compose.yaml).
    env: { MSGPACKR_NATIVE_ACCELERATION_DISABLED: "true" },
  },
});
