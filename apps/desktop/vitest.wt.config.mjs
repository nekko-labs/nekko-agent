import { defineConfig } from 'vitest/config';
import path from 'node:path';
export default defineConfig({ resolve: { alias: { '@nekko-agent/shared': path.resolve('../../packages/shared/src/index.ts') } }, test: { environment: 'jsdom' } });
