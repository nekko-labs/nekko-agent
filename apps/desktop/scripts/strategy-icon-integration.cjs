// Usage: node apps/desktop/scripts/strategy-icon-integration.cjs [label] [source checkout] [motion seconds]
// Captures a chat turn's Strategy row and its icon's hover motion in a hidden, off-screen,
// non-focusable Electron window. Pass another checkout as the source for a "before" shot.
// Output goes to .shots/layout-evidence/<label> (ignored by git).
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const repo = path.resolve(__dirname, '../../..');
const label = process.argv[2] || 'strategy-icon-after';
const source = path.resolve(process.argv[3] || repo);
const out = path.join(repo, '.shots/layout-evidence', label);
const renderer = path.relative(out, path.join(source, 'apps/desktop/src/renderer')).replaceAll('\\', '/');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'page-input.css'), `@import "${renderer}/styles.css";\n@source "${renderer}";\n`);
const modules = process.env.NEKKO_TEST_MODULES || path.join(repo, 'node_modules');
const result = spawnSync(process.execPath, [path.join(__dirname, 'layout-evidence-integration.cjs')], {
  stdio: 'inherit',
  windowsHide: true,
  env: {
    ...process.env,
    NEKKO_TEST_LABEL: label,
    NEKKO_TEST_MODULES: modules,
    NEKKO_MOTION_END: process.argv[4] || '1',
    ...(source !== repo ? { NEKKO_TEST_SOURCE: source } : {}),
    NEKKO_LAYOUT_STYLES: 'page-input.css',
    NEKKO_LAYOUT_FIXTURE: 'strategy-icon-fixture.tsx',
    NEKKO_LAYOUT_SANDBOX: 'strategy-icon-sandbox.cjs',
  },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
