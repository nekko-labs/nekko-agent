// node apps/desktop/scripts/notes-plugin-integration.cjs
// Captures the Notes plugin's strip (plugins/notes) under a chat's message box in
// a hidden window: chat A with three notes, chat B empty, and the plugin off, in
// light and dark. Writes only to this worktree's ignored .shots directory.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const repo = path.resolve(__dirname, '../../..');
const renderer = path.join(repo, 'apps/desktop/src/renderer');
const label = 'notes-plugin';
const out = path.join(repo, '.shots/layout-evidence', label);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'fixture.css'), `@import "${renderer}/styles.css";\n@source "${renderer}";\n`);
const result = spawnSync(process.execPath, [path.join(__dirname, 'layout-evidence-integration.cjs')], {
  stdio: 'inherit',
  windowsHide: true,
  env: {
    ...process.env,
    NEKKO_TEST_LABEL: label,
    NEKKO_LAYOUT_FIXTURE: 'notes-plugin-fixture.tsx',
    NEKKO_LAYOUT_SANDBOX: 'notes-plugin-sandbox.cjs',
    NEKKO_LAYOUT_FRAME_SRC: 'mod',
  },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
