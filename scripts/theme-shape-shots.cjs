// Before/after pictures of a plugin theme that sets font, corners, density and panes (#4956): the real
// desktop renderer (the Agents page with a chat) in the fixture's light and dark themes. "before" is
// the base branch (NEKKO_EVIDENCE_BASE, default origin/main), which ignores the new fields.
//
//   node scripts/theme-shape-shots.cjs
//
// Hidden, off-screen, network-blocked Electron window: it never shows over the desktop and takes
// no focus (docs/runbooks/visual-evidence.md). Output in .shots/theme-shape (untracked).
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const repo = path.resolve(__dirname, '..');
const base = process.env.NEKKO_EVIDENCE_BASE || 'origin/main';
const manifestFile = path.join(__dirname, 'theme-shape-shots-manifest.json');
const resolve = (x) => require.resolve(x, { paths: [path.join(repo, 'apps/desktop'), repo] });
const out = path.join(repo, '.shots/theme-shape');
(async () => {
  fs.mkdirSync(out, { recursive: true });
  let failed = false;
  for (const kind of ['before', 'after']) {
    const dir = path.join(out, kind); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
    let entry = path.join(__dirname, 'theme-shape-shots-fixture.tsx'), shared = path.join(repo, 'packages/shared/src/index.ts'), rendererRoot = path.join(repo, 'apps/desktop/src/renderer'), twBase = repo;
    if (kind === 'before') {
      const source = path.join(dir, 'source'); fs.mkdirSync(source, { recursive: true });
      const gitArchive = cp.spawnSync('git', ['archive', base, 'apps/desktop/src', 'packages/shared/src', 'docs/hub', 'vendor/mermaid'], { cwd: repo, encoding: null, maxBuffer: 50e6 });
      if (gitArchive.error) throw gitArchive.error;
      if (gitArchive.status) throw new Error(`git archive failed with status ${gitArchive.status}`);
      const tarExtract = cp.spawnSync('tar', ['-x', '-C', source], { cwd: repo, input: gitArchive.stdout, encoding: null, maxBuffer: 50e6 });
      if (tarExtract.error) throw tarExtract.error;
      if (tarExtract.status) throw new Error(`tar extract failed with status ${tarExtract.status}`);
      for (const f of ['theme-shape-shots-shell.ts']) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
      entry = path.join(dir, 'fixture.tsx');
      fs.writeFileSync(entry, fs.readFileSync(path.join(__dirname, 'theme-shape-shots-fixture.tsx'), 'utf8').replaceAll('../apps/desktop/src/renderer', path.join(source, 'apps/desktop/src/renderer').replaceAll('\\', '/')));
      shared = path.join(source, 'packages/shared/src/index.ts'); rendererRoot = path.join(source, 'apps/desktop/src/renderer'); twBase = source;
    }
    fs.cpSync(path.join(rendererRoot, 'public/providers'), path.join(dir, 'providers'), { recursive: true });
    const modules = path.resolve(path.dirname(resolve('esbuild')), '../..');
    await require(resolve('esbuild')).build({ entryPoints: [entry], bundle: true, jsx: 'automatic', conditions: ['style', 'browser', 'import', 'default'], format: 'iife', outfile: path.join(dir, 'fixture.js'), nodePaths: [modules], alias: { '@nekko-agent/shared': shared, 'plugin-manifest': manifestFile }, loader: { '.woff2': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl', '.wasm': 'file' }, logLevel: 'error' });
    const css = await require(resolve('postcss'))([require(resolve('@tailwindcss/postcss'))({ base: twBase })]).process(fs.readFileSync(path.join(dir, 'fixture.css'), 'utf8'), { from: path.join(dir, 'fixture.css') });
    fs.writeFileSync(path.join(dir, 'styled.css'), css.css);
    fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'"><link rel="stylesheet" href="styled.css"></head><body><div id="root"></div><script src="fixture.js"></script></body></html>`);
    const env = { ...process.env, NEKKO_SHOTS_DIR: dir, NEKKO_SHOTS_OUT: out, NEKKO_SHOTS_KIND: kind, NEKKO_SHOTS_MANIFEST: fs.readFileSync(manifestFile, 'utf8') };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = cp.spawnSync(require(resolve('electron')), [path.join(__dirname, 'theme-shape-shots-electron.cjs')], { cwd: repo, env, windowsHide: true, stdio: 'inherit', timeout: 180000 });
    if (r.error) throw r.error;
    for (const name of fs.readdirSync(dir)) if (name.startsWith('profile-')) fs.rmSync(path.join(dir, name), { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
    if (r.status) failed = true;
  }
  process.exitCode = failed ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
