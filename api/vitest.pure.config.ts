import { defineConfig } from 'vitest/config';

// Tests that mock the database and Redis themselves (*.pure.test.ts): no setup file, so they never touch a database.
// The default config (vitest.config.ts) skips them, because its setup file drops and rebuilds a real Postgres schema.
export default defineConfig({
  test: { include: ['test/**/*.pure.test.ts'], testTimeout: 15_000 },
});
