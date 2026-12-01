// Usage: node apps/desktop/scripts/agent-apps-integration.cjs [label]
// Captures the Agent apps page in a hidden, off-screen, non-focusable Electron window with a
// synthetic bridge. Output goes to .shots/layout-evidence/<label> (ignored by git).
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const repo = path.resolve(__dirname, '../../..');
const label = process.argv[2] || 'agent-apps-after';
const out = path.join(repo, '.shots/layout-evidence', label);
const renderer = path.relative(out, path.join(repo, 'apps/desktop/src/renderer')).replaceAll('\\', '/');
fs.mkdirSync(out, { recursive: true });
for (const f of ['openclaw-connect-plans.json', 'agent-apps-plans.json']) fs.copyFileSync(path.join(__dirname, f), path.join(out, f));
fs.writeFileSync(path.join(out, 'page-input.css'), `@import "${renderer}/styles.css";\n@source "${renderer}";\n`);
const result = spawnSync(process.execPath, [path.join(__dirname, 'layout-evidence-integration.cjs')], { stdio: 'inherit', env: { ...process.env, NEKKO_TEST_LABEL: label, NEKKO_LAYOUT_STYLES: 'page-input.css', NEKKO_LAYOUT_FIXTURE: 'agent-apps-fixture.tsx', NEKKO_LAYOUT_SANDBOX: 'agent-apps-sandbox.cjs' } });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
