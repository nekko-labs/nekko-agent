// The live editing client for a shared file's web page (apps/website/live.js): packages/shared's TypeScript
// and Yjs in one file the browser loads only when a file is being edited together. Part of the site's build
// (build-docs.mjs); on its own: node scripts/build-live-share.mjs
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = resolve(fileURLToPath(import.meta.url), '../..');

export async function writeLiveShare(site = join(root, 'apps/website')) {
  const licence = ['yjs', 'lib0', 'isomorphic.js'].map((name) => `${name}: ${readFileSync(join(root, 'node_modules', name, 'LICENSE'), 'utf8').trim()}`).join('\n\n');
  await build({
    root, configFile: false, envDir: false, publicDir: false, logLevel: 'warn',
    build: {
      outDir: site, emptyOutDir: false, copyPublicDir: false, target: 'es2022', minify: true,
      lib: { entry: join(root, 'packages/shared/src/live-share.ts'), formats: ['es'], fileName: () => 'live-share.js' },
      rolldownOptions: { output: { postBanner: `/*!\n${licence.replace(/\*\//g, '* /')}\n*/` } },
    },
  });
  return 'live-share.js: the live editing client';
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(await writeLiveShare());
