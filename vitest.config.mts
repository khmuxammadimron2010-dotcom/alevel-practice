import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./", import.meta.url)) } },
  test: {
    include: ["tests/**/*.test.ts"],
    // SAFETY: tests must never reach the real (Neon) database. Tests that need a database
    // use the in-memory one in tests/helpers/pglite.ts. If a test ever forgets and uses the
    // real connection code, it gets this address, which cannot connect to anything.
    env: { DATABASE_URL: "postgresql://tests-must-not-use-a-real-database:x@invalid.invalid:5432/none" },
  },
});
