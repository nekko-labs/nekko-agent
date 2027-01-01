// Renderer evidence for the Agents page as tabs (#4957): the board (default, as on main) and the tabs view
// of the real CommandCenterView, in Light Nekko and Dusk at desktop width, plus the tab behaviours.
// Hidden, off-screen, network-blocked Electron window. Output: .shots/agents-tabs-evidence (untracked).
// NEKKO_ELECTRON may point at an Electron binary when this worktree installed with --ignore-scripts.
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const repo = path.resolve(__dirname, '..'), dir = path.join(repo, '.shots/agents-tabs-evidence');
const resolve = (x) => require.resolve(x, { paths: [path.join(repo, 'apps/desktop'), repo] });
(async () => {
  fs.mkdirSync(dir, { recursive: true });
  const modules = path.resolve(path.dirname(resolve('esbuild')), '../..');
  await require(resolve('esbuild')).build({
    entryPoints: [path.join(__dirname, 'agents-tabs-evidence-fixture.tsx')], bundle: true, jsx: 'automatic',
    conditions: ['style', 'browser', 'import', 'default'], format: 'iife', outfile: path.join(dir, 'fixture.js'), nodePaths: [modules],
    alias: { '@nekko-agent/shared': path.join(repo, 'packages/shared/src/index.ts') },
    loader: { '.woff2': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl', '.wasm': 'file' }, logLevel: 'error',
  });
  const css = await require(resolve('postcss'))([require(resolve('@tailwindcss/postcss'))({ base: repo })]).process(fs.readFileSync(path.join(dir, 'fixture.css'), 'utf8'), { from: path.join(dir, 'fixture.css') });
  fs.writeFileSync(path.join(dir, 'styled.css'), css.css);
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'"><link rel="stylesheet" href="styled.css"></head><body><div id="root"></div><script src="fixture.js"></script></body></html>`);
  const env = { ...process.env, NEKKO_EVIDENCE_DIR: dir }; delete env.ELECTRON_RUN_AS_NODE;
  const electron = process.env.NEKKO_ELECTRON || require(resolve('electron'));
  const r = cp.spawnSync(electron, [path.join(__dirname, 'agents-tabs-evidence-electron.cjs')], { cwd: repo, env, windowsHide: true, stdio: 'inherit', timeout: 240000 });
  if (r.error) throw r.error;
  process.exitCode = r.status || 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
