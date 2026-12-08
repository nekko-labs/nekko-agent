import { availableParallelism } from 'node:os';

// Agent shells also set CI=1 locally. Only our GitHub Actions jobs should
// retain Vitest's automatic pool size. An explicit --maxWorkers still wins.
export const localWorkers = process.env.GITHUB_ACTIONS === 'true'
  ? {}
  : { maxWorkers: Math.min(10, Math.max(1, availableParallelism() - 1)) };
