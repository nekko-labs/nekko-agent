// The routine lane owns every scripts/**/*.test.mjs unless its primary owner is
// listed here. `--list` prints the inventory, including new files before staging.
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const routine = 'npm run test:scripts';
const exceptions = new Map([
  ['scripts/agent-browser-native.test.mjs', 'npm run test:browser -w @nekko-agent/desktop'],
  ['scripts/agent-browser-native-smoke.test.mjs', 'npm run test:browser -w @nekko-agent/desktop'],
  ['scripts/ios-turn-details-diagnostic.test.mjs', '.github/workflows/turn-details-contracts.yml'],
  ['scripts/perf/browser-runtime.test.mjs', 'npm run test:perf-browser'],
]);

export function inventory(cwd = root) {
  // Git pathspecs (not shell globs) include subdirectories on Windows too.
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'scripts/*.test.mjs'], { cwd, encoding: 'utf8' })
    .split('\0').filter(Boolean).sort();
  for (const file of exceptions.keys()) {
    if (!files.includes(file)) throw new Error(`Stale script test owner: ${file}`);
  }
  return files.map(file => ({ file, owner: exceptions.get(file) ?? routine }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rows = inventory();
  if (process.argv.includes('--list')) {
    for (const { file, owner } of rows) console.log(`${file}\t${owner}`);
  } else {
    const files = rows.filter(row => row.owner === routine).map(row => row.file);
    if (!files.length) throw new Error('No routine script tests discovered');
    const result = spawnSync(process.execPath, ['--test', ...files], { cwd: root, stdio: 'inherit' });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  }
}
