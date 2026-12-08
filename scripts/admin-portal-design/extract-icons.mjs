// Copies the Gentleface line icons the admin portal uses out of the desktop icon set,
// so the website carries seven icons and not the whole file.
//
//   node scripts/admin-portal-design/extract-icons.mjs
//
// To use another icon in the portal, add its name to WANT and run this again.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const WANT = ['search', 'arrow-up-right', 'refresh', 'download', 'log-out', 'sidebar-expand', 'play-circle'];
const path = rel => fileURLToPath(new URL(`../../${rel}`, import.meta.url));
const src = readFileSync(path('apps/desktop/src/renderer/gentleface-icons.tsx'), 'utf8');
const BACKSLASH = String.fromCharCode(92);

const out = {};
for (const name of WANT) {
  // Entries are written as 'name': { line: "..." or "name": {\n    line: "..."
  const m = new RegExp(`['"]${name}['"]:\\s*\\{\\s*line:\\s*"`).exec(src);
  if (!m) throw new Error(`No Gentleface icon named ${name} in the desktop set`);
  let j = m.index + m[0].length;
  let body = '';
  while (!(src[j] === '"' && src[j - 1] !== BACKSLASH)) { body += src[j]; j++; }
  out[name] = JSON.parse(`"${body}"`).replace(/ fill="currentColor"/g, '');
}

const header = '/* Gentleface icons (https://www.gentleface.com, MIT license), line variants on a 16x16 grid.\n   Written by scripts/admin-portal-design/extract-icons.mjs from the desktop icon set. Do not edit. */\n';
writeFileSync(path('apps/website/admin/portal/icons.js'), `${header}export const ICONS = ${JSON.stringify(out, null, 1)};\n`);
console.log(`icons.js: ${Object.keys(out).length} icons`);
