import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["apps/**/*.{test,spec}.{ts,tsx}"],
    fileParallelism: false,
    maxWorkers: 1,
    restoreMocks: true,
    clearMocks: true,
  },
});
