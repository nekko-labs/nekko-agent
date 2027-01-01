import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The API's own tests.
// testTimeout and hookTimeout are both raised because each test's beforeEach creates a
// fresh PGlite instance and runs all migrations. That work is legitimately ~1-30 s under
// concurrent machine load, so both the test body timeout and the hook timeout must match.
// share-live.test.ts runs the apps' own client from packages/shared against this service. Yjs for it
// comes from here, because this service's CI installs only this folder.
export default defineConfig({
  resolve: { alias: { yjs: fileURLToPath(new URL('./node_modules/yjs/dist/yjs.mjs', import.meta.url)) } },
  test: {
    // CI runs these release checks with `node --test scripts/guards.test.mjs` before Vitest.
    exclude: ['node_modules/**', 'dist/**', 'scripts/guards.test.mjs'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
