import { localWorkers } from './scripts/vitest-local.mjs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Root `npm test` runs every workspace's Vitest suite in one process and one
// worker pool instead of six sequential `vitest run`s. Each project keeps its
// package as root, so include/exclude, tsconfig (desktop's JSX) and the
// package's own vitest.config.ts (shared, cli and local-web-ui exclude dist/) apply exactly
// as under `npm test -w <pkg>`, which still works on its own.
// apps/nekko-agent-api keeps its own runner and is not part of root
// `npm test`.
const packages = ['packages/shared', 'packages/profile', 'apps/desktop', 'apps/local-web-ui', 'apps/relay-server', 'apps/artifact-server', 'apps/cli', 'apps/website'];
const cwdSetup = fileURLToPath(new URL('./scripts/vitest-project-cwd.ts', import.meta.url));

export default defineConfig({
  test: {
    ...localWorkers,
    projects: packages.map(dir => ({
      // Vitest schedules by project: each project needs the same budget as a
      // standalone run (the root setting alone does not cap inline projects).
      extends: `./${dir}/vitest.config.ts`,
      root: dir,
      test: {
        name: dir,
        // Tests that resolve paths against process.cwd() (desktop's esbuild
        // fixtures, for one) expect the package directory, as under npm -w.
        setupFiles: [cwdSetup],
        provide: { projectRoot: fileURLToPath(new URL(`./${dir}/`, import.meta.url)) },
      },
    })),
  },
});
