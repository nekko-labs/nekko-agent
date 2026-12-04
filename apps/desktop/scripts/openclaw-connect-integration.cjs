// Usage: node apps/desktop/scripts/openclaw-connect-integration.cjs [baseline-worktree]
// With a baseline worktree it captures that revision's renderer (the "before"); without, this one.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const repo = path.resolve(__dirname, '../../..');
const source = process.argv[2] ? path.resolve(process.argv[2]) : repo;
const label = process.argv[2] ? 'openclaw-connect-before' : 'openclaw-connect-after';
const out = path.join(repo, '.shots/layout-evidence', label);
const renderer = path.relative(out, path.join(source, 'apps/desktop/src/renderer')).replaceAll('\\', '/');
fs.mkdirSync(out, { recursive: true });
// A baseline run builds a copy of the fixture inside `out`, so the plans it imports go there too.
fs.copyFileSync(path.join(__dirname, 'openclaw-connect-plans.json'), path.join(out, 'openclaw-connect-plans.json'));
fs.writeFileSync(path.join(out, 'page-input.css'), `@import "${renderer}/styles.css";\n@source "${renderer}";\n`);
const result = spawnSync(process.execPath, [path.join(__dirname, 'layout-evidence-integration.cjs')], { stdio: 'inherit', env: { ...process.env, NEKKO_TEST_SOURCE: source, NEKKO_TEST_LABEL: label, NEKKO_LAYOUT_STYLES: 'page-input.css', NEKKO_LAYOUT_FIXTURE: 'openclaw-connect-fixture.tsx', NEKKO_LAYOUT_SANDBOX: 'openclaw-connect-sandbox.cjs' } });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
