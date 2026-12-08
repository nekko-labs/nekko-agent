// Builds nekko-designs/admin-portal-design.html: one self-contained file holding
// the admin portal's storyboards, screen catalogue and interactive demo.
//
// The frames are not drawings. They mount the portal's own code
// (apps/website/admin/portal) on sample data, so the design and the product
// cannot drift apart. Run it again after the portal changes, and save a new
// version beside the old one once someone has seen it:
//
//   node scripts/build-admin-portal-design.mjs              # admin-portal-design.html
//   node scripts/build-admin-portal-design.mjs --version 2  # admin-portal-design-v2.html
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../', import.meta.url);
const path = rel => fileURLToPath(new URL(rel, root));
const args = process.argv.slice(2);
const version = args.includes('--version') ? args[args.indexOf('--version') + 1] : null;
const out = path(`nekko-designs/admin-portal-design${version && version !== '1' ? `-v${version}` : ''}.html`);

/** The colour tokens come straight from the app's stylesheet, as the website's own do. */
async function tokens() {
  const { tokensCss } = await import('./build-design-system.mjs').catch(() => ({}));
  const css = await readFile(path('apps/desktop/src/renderer/styles.css'), 'utf8');
  if (typeof tokensCss === 'function') return tokensCss(css);
  return readFile(path('apps/website/ds/tokens.css'), 'utf8');
}

async function fonts() {
  const face = async (family, file) => `@font-face{font-family:'${family}';font-style:normal;font-display:swap;font-weight:100 900;src:url(data:font/woff2;base64,${(await readFile(path(`apps/website/fonts/${file}`))).toString('base64')}) format('woff2')}`;
  return [await face('Geist', 'geist-latin-wght-normal.woff2'), await face('Geist Mono', 'geist-mono-latin-wght-normal.woff2')].join('\n');
}

const bundle = await build({
  entryPoints: [path('scripts/admin-portal-design/canvas.js')],
  bundle: true, format: 'iife', minify: true, write: false, target: 'es2022', legalComments: 'none',
});
const js = bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');

// The portal's stylesheet declares its fonts by URL; the design file carries them inline instead.
const portalCss = (await readFile(path('apps/website/admin/admin.css'), 'utf8')).replace(/@font-face\{[^}]*\}\n?/g, '');

const html = (await readFile(path('scripts/admin-portal-design/template.html'), 'utf8'))
  .replace('/*FONTS*/', () => '')
  .replace('/*TOKENS*/', await tokens().then(t => () => t))
  .replace('/*PORTAL_CSS*/', () => portalCss)
  .replace('/*BUNDLE*/', () => js);
const withFonts = html.replace('<style>\n', `<style>\n${await fonts()}\n`);

await writeFile(out, withFonts);
console.log(`${out}: ${(withFonts.length / 1024).toFixed(0)} KB`);
