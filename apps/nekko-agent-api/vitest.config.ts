import { defineConfig } from 'vitest/config';

// The API's own tests.
// testTimeout and hookTimeout are both raised because each test's beforeEach creates a
// fresh PGlite instance and runs all migrations. That work is legitimately ~1-30 s under
// concurrent machine load, so both the test body timeout and the hook timeout must match.
export default defineConfig({
  test: {
    exclude: ['node_modules/**', 'dist/**'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
