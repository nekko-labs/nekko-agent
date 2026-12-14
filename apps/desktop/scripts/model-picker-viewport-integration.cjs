// node apps/desktop/scripts/model-picker-viewport-integration.cjs before|after
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const repo = path.resolve(__dirname, '../../..');
const stage = process.argv[2];
if (stage !== 'before' && stage !== 'after') throw Error('Expected before or after');
const label = `model-picker-${stage}`;
const out = path.join(repo, '.shots/layout-evidence', label);
const source = process.env.NEKKO_TEST_SOURCE || repo;
const renderer = path.join(source, 'apps/desktop/src/renderer');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'fixture.css'), `@import "${renderer}/styles.css";\n@source "${renderer}";\n@source "${__dirname}/model-picker-viewport-fixture.tsx";\n`);
const profile = fs.mkdtempSync(path.join(out, 'profile-'));
const result = spawnSync(process.execPath, [path.join(__dirname, 'layout-evidence-integration.cjs')], {
  stdio: 'inherit', windowsHide: true,
  env: { ...process.env, NEKKO_TEST_LABEL: label, NEKKO_PICKER_STAGE: stage, NEKKO_PICKER_PROFILE: profile, NEKKO_LAYOUT_FIXTURE: 'model-picker-viewport-fixture.tsx', NEKKO_LAYOUT_SANDBOX: 'model-picker-viewport-sandbox.cjs' },
});
fs.rmSync(profile, { recursive: true, force: true });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
