import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: process.env.LIVE ? [] : ["test/live/**"],
    setupFiles: ["./test/setup-db.ts"],
    testTimeout: 30_000,
  },
});
