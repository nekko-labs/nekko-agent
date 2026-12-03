// Renderer evidence for #1179 (NR-3): the Settings note that Claude Agent and
// agent app chats get a new message, and the Agent apps page's Local model switch.
// New surfaces, so "after" only. Hidden, off-screen, network-blocked Electron
// window with a synthetic bridge. Output: .shots/internet-recovery-evidence.
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const repo = path.resolve(__dirname, '..'), dir = path.join(repo, '.shots/internet-recovery-evidence/after');
const resolve = (x) => require.resolve(x, { paths: [path.join(repo, 'apps/desktop'), repo] });
(async () => {
  fs.mkdirSync(dir, { recursive: true });
  // The app marks load from the renderer's public folder.
  for (const sub of ['providers', 'agent-apps']) {
    const from = path.join(repo, 'apps/desktop/src/renderer/public', sub);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(dir, sub), { recursive: true });
  }
  const modules = path.resolve(path.dirname(resolve('esbuild')), '../..');
  await require(resolve('esbuild')).build({
    entryPoints: [path.join(__dirname, 'internet-recovery-evidence-fixture.tsx')], bundle: true, jsx: 'automatic',
    conditions: ['style', 'browser', 'import', 'default'], format: 'iife', outfile: path.join(dir, 'fixture.js'), nodePaths: [modules],
    alias: { '@nekko-agent/shared': path.join(repo, 'packages/shared/src/index.ts') },
    loader: { '.woff2': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl', '.wasm': 'file' }, logLevel: 'error',
  });
  const css = await require(resolve('postcss'))([require(resolve('@tailwindcss/postcss'))({ base: repo })])
    .process(fs.readFileSync(path.join(dir, 'fixture.css'), 'utf8'), { from: path.join(dir, 'fixture.css') });
  fs.writeFileSync(path.join(dir, 'styled.css'), css.css);
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'"><link rel="stylesheet" href="styled.css"></head><body><div id="root"></div><script src="fixture.js"></script></body></html>`);
  const revision = cp.execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const env = { ...process.env, NEKKO_EVIDENCE_DIR: dir, NEKKO_EVIDENCE_REVISION: revision }; delete env.ELECTRON_RUN_AS_NODE;
  const r = cp.spawnSync(require(resolve('electron')), [path.join(__dirname, 'internet-recovery-evidence-electron.cjs')], { cwd: repo, env, windowsHide: true, stdio: 'inherit', timeout: 180000 });
  if (r.error) throw r.error;
  for (const name of fs.readdirSync(dir)) if (name.startsWith('profile-')) fs.rmSync(path.join(dir, name), { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
  if (r.status) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exitCode = 1; });
