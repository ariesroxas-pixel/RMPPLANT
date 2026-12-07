import { defineConfig } from "vitest/config";

// Database security tests against the local Supabase (start it with `npm run supabase:start`).
export default defineConfig({
  test: {
    include: ["tests/db/**/*.test.ts"],
    environment: "node",
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
