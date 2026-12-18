// node apps/desktop/scripts/plugin-chat-footer-integration.cjs
// Captures the chat-footer panel fixture (#5069) twice on one profile in a
// hidden window: a first run (chat A's counter to 3, then chat B), then a
// restart on the same profile (chat A again). Writes only to this worktree's
// ignored .shots directory.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const repo = path.resolve(__dirname, '../../..');
const renderer = path.join(repo, 'apps/desktop/src/renderer');
const label = 'plugin-chat-footer';
const out = path.join(repo, '.shots/layout-evidence', label);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'fixture.css'), `@import "${renderer}/styles.css";\n@source "${renderer}";\n`);
for (const phase of ['first', 'second']) {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'layout-evidence-integration.cjs')], {
    stdio: 'inherit',
    windowsHide: true,
    env: {
      ...process.env,
      NEKKO_TEST_LABEL: label,
      NEKKO_CHAT_PHASE: phase,
      NEKKO_LAYOUT_FIXTURE: 'plugin-chat-footer-fixture.tsx',
      NEKKO_LAYOUT_SANDBOX: 'plugin-chat-footer-sandbox.cjs',
      NEKKO_LAYOUT_FRAME_SRC: 'mod',
    },
  });
  if (result.error) throw result.error;
  if (result.status) {
    process.exitCode = result.status;
    break;
  }
}
