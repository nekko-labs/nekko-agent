import { localWorkers } from '../../scripts/vitest-local.mjs';
import { defineConfig } from 'vitest/config';

export default defineConfig({ test: localWorkers });
