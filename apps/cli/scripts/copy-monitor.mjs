// `tsc` compiles the CLI's TypeScript but leaves plain JavaScript alone, and
// the Model Server Monitor (src/monitor) is plain JavaScript so `npm run dev`
// can import it from source. Copy it beside the compiled run.js so dist/ runs.
// The bundles (bundle.mjs, bundle-app.mjs) inline it and need none of this.
import { cpSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const cliDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
cpSync(resolve(cliDir, 'src/monitor'), resolve(cliDir, 'dist/monitor'), {
  recursive: true,
  filter: (src) => statSync(src).isDirectory() || /\.(mjs|d\.mts)$/.test(src),
});
