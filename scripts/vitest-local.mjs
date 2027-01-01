import { availableParallelism } from 'node:os';

// Agent shells also set CI=1 locally. Only our GitHub Actions jobs should
// retain Vitest's automatic pool size. An explicit --maxWorkers still wins.
//
// A shared runner's disk can stall for seconds: one run took 2-10 s over file tests that
// take milliseconds, and five of them hit Vitest's 5 s limit (#5357). 20 s still stops a
// test that hangs. A limit written on a test itself wins over this one.
export const localWorkers = process.env.GITHUB_ACTIONS === 'true'
  ? { testTimeout: 20_000, hookTimeout: 20_000 }
  : { maxWorkers: Math.min(10, Math.max(1, availableParallelism() - 1)) };
