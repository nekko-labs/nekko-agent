// Catalog pictures for a theme plugin: the real desktop renderer (the Agents page with a chat) with
// each of the plugin's themes applied, as `images/preview.png` and `images/<theme>.png`.
//
//   node scripts/plugin-theme-shots.cjs plugins/ide
//
// Hidden, off-screen, network-blocked Electron window: it never shows over the desktop and takes
// no focus (docs/runbooks/visual-evidence.md). Writes into <plugin>/images/ and a report to
// .shots/plugin-theme-shots/. Unlike PR evidence shots these are committed with the plugin.
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const repo = path.resolve(__dirname, '..');
const folder = path.resolve(process.argv[2] || '');
if (!process.argv[2] || !fs.existsSync(path.join(folder, 'nekko.json'))) { console.error('usage: node scripts/plugin-theme-shots.cjs plugins/<name>'); process.exit(2); }
const resolve = (x) => require.resolve(x, { paths: [path.join(repo, 'apps/desktop'), repo] });
const dir = path.join(repo, '.shots/plugin-theme-shots', path.basename(folder));
(async () => {
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  fs.cpSync(path.join(repo, 'apps/desktop/src/renderer/public/providers'), path.join(dir, 'providers'), { recursive: true });
  const modules = path.resolve(path.dirname(resolve('esbuild')), '../..');
  await require(resolve('esbuild')).build({ entryPoints: [path.join(__dirname, 'plugin-theme-shots-fixture.tsx')], bundle: true, jsx: 'automatic', conditions: ['style', 'browser', 'import', 'default'], format: 'iife', outfile: path.join(dir, 'fixture.js'), nodePaths: [modules], alias: { '@nekko-agent/shared': path.join(repo, 'packages/shared/src/index.ts'), 'plugin-manifest': path.join(folder, 'nekko.json') }, loader: { '.woff2': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl', '.wasm': 'file' }, logLevel: 'error' });
  const css = await require(resolve('postcss'))([require(resolve('@tailwindcss/postcss'))({ base: repo })]).process(fs.readFileSync(path.join(dir, 'fixture.css'), 'utf8'), { from: path.join(dir, 'fixture.css') });
  fs.writeFileSync(path.join(dir, 'styled.css'), css.css);
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'"><link rel="stylesheet" href="styled.css"><style>html,body,#root{height:100%;margin:0;overflow:hidden}</style></head><body><div id="root"></div><script src="fixture.js"></script></body></html>`);
  const env = { ...process.env, NEKKO_SHOTS_DIR: dir, NEKKO_SHOTS_OUT: path.join(folder, 'images'), NEKKO_SHOTS_MANIFEST: fs.readFileSync(path.join(folder, 'nekko.json'), 'utf8') };
  delete env.ELECTRON_RUN_AS_NODE;
  const r = cp.spawnSync(require(resolve('electron')), [path.join(__dirname, 'plugin-theme-shots-electron.cjs')], { cwd: repo, env, windowsHide: true, stdio: 'inherit', timeout: 180000 });
  if (r.error) throw r.error;
  for (const name of fs.readdirSync(dir)) if (name.startsWith('profile-')) fs.rmSync(path.join(dir, name), { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
  process.exitCode = r.status || 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
