// node apps/desktop/scripts/model-picker-draft-integration.cjs
// Builds the draft-pairing picker fixture against this worktree's renderer and
// captures it hidden and off-screen (#5238).
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const repo = path.resolve(__dirname, '../../..');
const label = 'model-picker-draft';
const out = path.join(repo, '.shots/layout-evidence', label);
const source = process.env.NEKKO_TEST_SOURCE || repo;
const renderer = path.join(source, 'apps/desktop/src/renderer');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'fixture.css'), `@import "${renderer}/styles.css";\n@source "${renderer}";\n@source "${__dirname}/model-picker-draft-fixture.tsx";\n`);
const result = spawnSync(process.execPath, [path.join(__dirname, 'layout-evidence-integration.cjs')], {
  stdio: 'inherit', windowsHide: true,
  env: { ...process.env, NEKKO_TEST_LABEL: label, NEKKO_LAYOUT_FIXTURE: 'model-picker-draft-fixture.tsx', NEKKO_LAYOUT_SANDBOX: 'model-picker-draft-sandbox.cjs' },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;