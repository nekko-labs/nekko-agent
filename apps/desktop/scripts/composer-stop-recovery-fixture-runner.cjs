// #4656: layout-evidence launcher with Tailwind scanning scoped to the source renderer.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const repo = path.resolve(__dirname, '../../..');
const modules = process.env.NEKKO_TEST_MODULES || path.join(repo, 'node_modules');
const label = process.env.NEKKO_TEST_LABEL || '4656-after';
const out = path.join(repo, '.shots/layout-evidence', label);
async function main() {
  fs.mkdirSync(out, { recursive: true });
  const source = process.env.NEKKO_TEST_SOURCE || repo;
  const fixture = 'composer-stop-recovery-fixture.tsx';
  let entry = path.join(__dirname, fixture);
  if (source !== repo) {
    entry = path.join(out, 'fixture.tsx');
    fs.writeFileSync(entry, fs.readFileSync(path.join(__dirname, fixture), 'utf8').replaceAll('../src/renderer', path.join(source, 'apps/desktop/src/renderer').replaceAll('\\', '/')));
  }
  await require(path.join(modules, 'esbuild')).build({ entryPoints: [entry], bundle: true, jsx: 'automatic', conditions: ['style', 'browser', 'import', 'default'], format: 'iife', outfile: path.join(out, 'fixture.js'), nodePaths: [modules], alias: { react: path.join(modules, 'react'), 'react-dom/server': path.join(modules, 'react-dom/server.browser.js'), 'react-dom/client': path.join(modules, 'react-dom/client.js'), 'react-dom': path.join(modules, 'react-dom/index.js'), '@nekko-agent/shared': path.join(source, 'packages/shared/src/index.ts') }, loader: { '.woff2': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl', '.wasm': 'file' }, logLevel: 'error' });
  const styleInput = path.join(out, 'fixture.css');
  const css = await require(path.join(modules, 'postcss'))([require(path.join(modules, '@tailwindcss/postcss/dist/index.js'))({ base: path.join(source, 'apps/desktop/src/renderer') })]).process(fs.readFileSync(styleInput, 'utf8'), { from: styleInput });
  fs.writeFileSync(path.join(out, 'styled.css'), css.css);
  fs.writeFileSync(path.join(out, 'index.html'), `<!doctype html><html data-theme="dark"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'"><link rel="stylesheet" href="styled.css"></head><body style="margin:0;height:100vh"><div id="root" style="height:100%"></div><script src="fixture.js"></script></body></html>`);
  const env = { ...process.env, NEKKO_INTEGRATION_OUT: out }; delete env.ELECTRON_RUN_AS_NODE;
  const sandbox = path.join(__dirname, 'composer-stop-recovery-sandbox.cjs');
  const r = cp.spawnSync(require(path.join(modules, 'electron')), [sandbox], { cwd: repo, env, windowsHide: true, stdio: 'inherit', timeout: Number(process.env.NEKKO_TEST_TIMEOUT) || 30000 });
  if (r.error) throw r.error;
  process.exitCode = r.status ?? 1;
}
main().catch(e => { console.error(e); process.exitCode = 1; });
