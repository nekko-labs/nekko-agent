// The creator kit's zip (nekkoagent.com/creator-kit): the HD clips, stills and
// README in apps/website/creator-kit, plus the brand files. Like the brand pack,
// the zip is not committed: scripts/build-docs.mjs calls writeCreatorKitZip() on
// deploy, so the zip and the files beside it cannot disagree.
// The clips are rendered from video/pillars at 1920x1080:
//   npx remotion render src/index.tsx Pillar-<id>-<dark|light> out.mp4 --codec=h264 --crf=14 --pixel-format=yuv420p --scale=1.5
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRAND_DIR, zip } from './make-brand-kit.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const KIT_DIR = join(repo, 'apps', 'website', 'creator-kit');
export const KIT_ZIP = 'nekko-agent-creator-kit.zip';
const ROOT = 'nekko-agent-creator-kit';

export function writeCreatorKitZip() {
  const entries = [{ name: `${ROOT}/README.txt`, data: readFileSync(join(KIT_DIR, 'README.txt')) }];
  for (const dir of ['clips', 'stills']) {
    for (const f of readdirSync(join(KIT_DIR, dir)).sort()) entries.push({ name: `${ROOT}/${dir}/${f}`, data: readFileSync(join(KIT_DIR, dir, f)) });
  }
  for (const f of readdirSync(BRAND_DIR).sort()) {
    if (/\.(svg|png|md)$/.test(f) && !f.startsWith('brand-pack-') && !f.includes('banner')) entries.push({ name: `${ROOT}/brand/${f}`, data: readFileSync(join(BRAND_DIR, f)) });
  }
  writeFileSync(join(KIT_DIR, KIT_ZIP), zip(entries));
  return entries.map((e) => e.name);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`creator-kit/${KIT_ZIP}: ${writeCreatorKitZip().length} files`);
}
