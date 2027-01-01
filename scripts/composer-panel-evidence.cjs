// Before/after evidence for the composer panel (#4958): the card as on the
// base commit, and the panel as on this tree. Output in .shots/composer-panel-evidence/ (untracked).
//   node scripts/composer-panel-evidence.cjs [base-ref, default origin/main]
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const repo = path.resolve(__dirname, '..'), out = path.join(repo, '.shots/composer-panel-evidence');
const base = process.argv[2] || 'origin/main';
const resolve = (x) => require.resolve(x, { paths: [path.join(repo, 'apps/desktop'), repo] });
(async () => {
  fs.mkdirSync(out, { recursive: true });
  for (const kind of ['before', 'after']) {
    const dir = path.join(out, kind); fs.mkdirSync(dir, { recursive: true });
    let entry = path.join(__dirname, 'composer-panel-evidence-fixture.tsx'), shared = path.join(repo, 'packages/shared/src/index.ts');
    if (kind === 'before') {
      const tree = path.join(dir, 'tree'); fs.mkdirSync(tree, { recursive: true });
      const paths = cp.execFileSync('git', ['ls-tree', '-r', '--name-only', base, 'apps/desktop/src', 'vendor/mermaid', 'packages/shared/src'], { cwd: repo, encoding: 'utf8' }).trim().split('\n');
      for (const p of paths) { const dest = path.join(tree, p); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, cp.execFileSync('git', ['show', `${base}:${p}`], { cwd: repo, maxBuffer: 20e6 })); }
      entry = path.join(tree, 'scripts/fixture.tsx'); fs.mkdirSync(path.dirname(entry), { recursive: true });
      fs.writeFileSync(entry, fs.readFileSync(path.join(__dirname, 'composer-panel-evidence-fixture.tsx'), 'utf8'));
      shared = path.join(tree, 'packages/shared/src/index.ts');
    }
    const modules = path.resolve(path.dirname(resolve('esbuild')), '../..');
    await require(resolve('esbuild')).build({ entryPoints: [entry], bundle: true, jsx: 'automatic', conditions: ['style', 'browser', 'import', 'default'], format: 'iife', outfile: path.join(dir, 'fixture.js'), nodePaths: [modules, path.join(repo, 'apps/desktop/node_modules')], alias: { '@nekko-agent/shared': shared }, loader: { '.woff2': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl', '.wasm': 'file' } });
    const cssIn = path.join(dir, 'fixture.css');
    const css = await require(resolve('postcss'))([require(resolve('@tailwindcss/postcss'))({ base: repo })]).process(fs.readFileSync(cssIn, 'utf8'), { from: cssIn });
    fs.writeFileSync(path.join(dir, 'styled.css'), css.css);
    fs.writeFileSync(path.join(dir, 'style.js'), `localStorage.clear();${kind === 'after' ? "localStorage.setItem('nekko.composerStyle','panel');" : ''}`);
    fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'"><link rel="stylesheet" href="styled.css"></head><body><div id="root"></div><script src="style.js"></script><script src="fixture.js"></script></body></html>`);
    const env = { ...process.env, NEKKO_EVIDENCE_DIR: dir, NEKKO_EVIDENCE_KIND: kind }; delete env.ELECTRON_RUN_AS_NODE;
    const r = cp.spawnSync(require(resolve('electron')), [path.join(__dirname, 'composer-panel-evidence-electron.cjs')], { cwd: repo, env, stdio: 'inherit', timeout: 240000 });
    console.log(kind, 'exit', r.status);
    for (const n of fs.readdirSync(dir)) if (n.startsWith('profile-')) fs.rmSync(path.join(dir, n), { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
