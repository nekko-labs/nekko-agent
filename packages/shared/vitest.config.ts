import { localWorkers } from '../../scripts/vitest-local.mjs';
import { configDefaults, defineConfig } from 'vitest/config';

// tsc compiles the tests into dist/ too; run them once, from src/.
export default defineConfig({
  test: { ...localWorkers, exclude: [...configDefaults.exclude, 'dist/**'] },
});
