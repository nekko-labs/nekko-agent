// Captures the onboarding model steps (models-steps-fixture.tsx) off-screen, in an isolated, network-blocked profile.
// NEKKO_TEST_MODULES may point at another checkout's node_modules when this worktree has no Electron binary.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const repo = path.resolve(__dirname, '../../..');
const label = 'models-steps';
const out = path.join(repo, '.shots/layout-evidence', label);
const renderer = path.relative(out, path.join(repo, 'apps/desktop/src/renderer')).replaceAll('\\', '/');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'models-steps.css'), `@import "${renderer}/styles.css";\n@source "${renderer}";\n`);
const run = spawnSync(process.execPath, [path.join(__dirname, 'layout-evidence-integration.cjs')], {
  stdio: 'inherit', env: { ...process.env, NEKKO_TEST_LABEL: label, NEKKO_LAYOUT_STYLES: 'models-steps.css', NEKKO_LAYOUT_FIXTURE: 'models-steps-fixture.tsx', NEKKO_LAYOUT_SANDBOX: 'models-steps-sandbox.cjs' },
});
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
