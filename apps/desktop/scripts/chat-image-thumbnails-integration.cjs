// Matched hidden Electron baseline/head using the same chat, renderer and dimensions.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const repo = path.resolve(__dirname, '../../..');
const baseline = process.env.NEKKO_TEST_REVISION;
const label = `chat-image-${baseline ? 'before' : 'after'}`;
const out = path.join(repo, '.shots/layout-evidence', label);
fs.mkdirSync(out, { recursive: true });
let source = repo;
if (baseline) {
  source = path.join(out, 'base-source');
  fs.mkdirSync(source, { recursive: true });
  const archive = path.join(out, 'base.tar');
  cp.execFileSync('git', ['archive', `--output=${archive}`, baseline, 'apps/desktop/src', 'packages/shared/src', 'docs/hub/whats-new.json'], { cwd: repo, windowsHide: true });
  cp.execFileSync('tar', ['-xf', archive, '-C', source], { windowsHide: true });
}
const renderer = path.join(source, 'apps/desktop/src/renderer').replaceAll('\\', '/');
fs.writeFileSync(path.join(out, 'fixture.css'), `@import "${renderer}/styles.css";\n@source "${renderer}";\n`);
const run = cp.spawnSync(process.execPath, [path.join(__dirname, 'layout-evidence-integration.cjs')], {
  cwd: repo, stdio: 'inherit', windowsHide: true,
  env: { ...process.env, NEKKO_TEST_LABEL: label, NEKKO_TEST_SOURCE: source, NEKKO_LAYOUT_SANDBOX: 'verification-evidence-sandbox.cjs', NEKKO_VERIFY_PHOTO_VIEWER: baseline ? 'raster-before' : 'raster-after' },
});
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
