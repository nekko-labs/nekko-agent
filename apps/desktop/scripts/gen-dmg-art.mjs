// Generates the macOS disk image window background (nekko-designs/
// one-click-installer-design-v2.html, frame 05): one icon to double-click,
// "Install Nekko Agent", and the app itself in an install folder beside it for
// anyone who would rather drag.
// Run: node apps/desktop/scripts/gen-dmg-art.mjs
//
// Writes build/background.png (640x400) and build/background@2x.png. dmg-builder
// merges the pair into a HiDPI .tiff itself (tiffutil -cathidpicheck), and the
// 1x size sets the Finder window size. The icon positions in the `dmg` section
// of electron-builder.yml must match INSTALLER_X/Y and FOLDER_X/Y below.
//
// Everything is drawn on a 2px grid at 1x (4px at 2x) so the art stays crisp
// pixel art at both scales; there are no fonts, the lettering is a 5x7 bitmap.
import { Jimp, rgbaToInt } from 'jimp';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const build = resolve(__dirname, '../build');

export const W = 640;
export const H = 400;
export const INSTALLER_X = 320;
export const INSTALLER_Y = 190;
export const FOLDER_X = 560;
export const FOLDER_Y = 230;

const S = 2; // drawn at 2x, downscaled with nearest neighbour for 1x
const rgb = (hex) => rgbaToInt((hex >> 16) & 255, (hex >> 8) & 255, hex & 255, 255);
const BG_TOP = 0x241424;
const BG_BOTTOM = 0x190019;
const GRID = rgb(0x301c2c);
const WHITE = rgb(0xffffff);
const PLUM_LIGHT = rgb(0xc99bb3);
// Finder draws the icon labels in black over the background, dark mode
// included (checked on macOS 27), so the labels sit on light plum ledges.
const LEDGE = rgb(0xc99bb3);
const LEDGE_EDGE = rgb(0xe6d0dc);
const LEDGE_SHADOW = rgb(0x854f6c);

const img = new Jimp({ width: W * S, height: H * S, color: rgb(BG_TOP) });

// Rect in 1x coordinates.
const rect = (x, y, w, h, c) => {
  for (let yy = Math.round(y * S); yy < Math.round((y + h) * S); yy++)
    for (let xx = Math.round(x * S); xx < Math.round((x + w) * S); xx++)
      if (xx >= 0 && yy >= 0 && xx < W * S && yy < H * S) img.setPixelColor(c, xx, yy);
};

// Background: vertical gradient plus the faint grid from the brand banner.
for (let y = 0; y < H; y++) {
  const t = y / (H - 1);
  const mix = (a, b, sh) => Math.round(((a >> sh) & 255) * (1 - t) + ((b >> sh) & 255) * t);
  const c = rgbaToInt(mix(BG_TOP, BG_BOTTOM, 16), mix(BG_TOP, BG_BOTTOM, 8), mix(BG_TOP, BG_BOTTOM, 0), 255);
  rect(0, y, W, 1, c);
}
for (let x = 0; x < W; x += 32) rect(x, 0, 1, H, GRID);
for (let y = 8; y < H; y += 32) rect(0, y, W, 1, GRID);

// Bitmap sprite: each character is one block of `px` 1x pixels.
const sprite = (rows, x, y, px, palette) => {
  rows.forEach((row, r) =>
    [...row].forEach((ch, c) => {
      const col = palette[ch];
      if (col !== undefined) rect(x + c * px, y + r * px, px, px, col);
    }),
  );
};

// 5x7 caps font, just the glyphs the copy needs.
const FONT = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.####'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['###', '.#.', '.#.', '.#.', '.#.', '.#.', '###'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  "'": ['#', '#', '.', '.', '.', '.', '.'],
  ',': ['.', '.', '.', '.', '.', '#', '#'],
  '.': ['.', '.', '.', '.', '.', '.', '#'],
  '?': ['.###.', '#...#', '....#', '...#.', '..#..', '.....', '..#..'],
  '-': ['.....', '.....', '.....', '####.', '.....', '.....', '.....'],
  ' ': ['..', '..', '..', '..', '..', '..', '..'],
};
const textWidth = (s, px, gap) =>
  [...s].reduce((w, ch) => w + (FONT[ch][0].length + gap) * px, 0) - gap * px;
const text = (s, cx, y, px, color, gap = 1) => {
  let x = cx - textWidth(s, px, gap) / 2;
  for (const ch of s) {
    sprite(FONT[ch], x, y, px, { '#': color });
    x += (FONT[ch][0].length + gap) * px;
  }
};

// Copy goes at the top: a user whose Finder shows the path and status bars
// loses the bottom ~50px of the window to them.
text('DOUBLE-CLICK TO INSTALL', W / 2, 16, 2, WHITE);
text('PREFER TO DRAG IT YOURSELF? THE APP IS IN THE INSTALL FOLDER.', W / 2, 38, 1, PLUM_LIGHT, 1);

// Ledges the icons stand on: Finder draws icon labels in black, so each label
// sits on light plum.
const ledge = (cx, iconY, w) => {
  const x = cx - w / 2;
  const y = iconY + 58;
  rect(x, y, w, 2, LEDGE_EDGE);
  rect(x, y + 2, w, 24, LEDGE);
  // stepped pixel underside
  rect(x + 6, y + 26, w - 12, 4, LEDGE_SHADOW);
  rect(x + 16, y + 30, w - 32, 4, LEDGE_SHADOW);
  rect(x + 32, y + 34, w - 64, 4, LEDGE_SHADOW);
};
ledge(INSTALLER_X, INSTALLER_Y, 196);
ledge(FOLDER_X, FOLDER_Y, 112);

// A small pixel arrow from the hint down to the folder.
for (let i = 0; i < 6; i++) rect(FOLDER_X - 2, 62 + i * 14, 4, 6, PLUM_LIGHT);
sprite(['#######', '.#####.', '..###..', '...#...'], FOLDER_X - 7, 146, 2, { '#': PLUM_LIGHT });

await img.write(resolve(build, 'background@2x.png'));
const one = img.clone().resize({ w: W, h: H, mode: 'nearestNeighbor' });
await one.write(resolve(build, 'background.png'));
console.log(`wrote background.png (${W}x${H}) + background@2x.png`);
