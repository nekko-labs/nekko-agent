#!/usr/bin/env node
/**
 * The profile cats (spec/platform/profiles.md): drawn here once, on the same
 * 32px grid as Nekko's head, and written for the desktop, iPhone and Android.
 *
 *   node scripts/build-profile-cats.mjs          write the files
 *   node scripts/build-profile-cats.mjs --check  fail when they are out of date
 *
 * A cat is a list of layers, each one colour and the cells it fills. Two
 * colours are names: `line` is the outline, which follows the theme (pale on
 * dark, dark on light), and `tint` is the thing the cat wears, in the
 * profile's own colour. Every other colour is the cat's coat and never changes.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const N = 32;
const OUTPUTS = [
  '../apps/desktop/src/renderer/profileCats.json',
  '../apps/ios/App/Resources/profile-cats.json',
  '../apps/android/app/src/main/res/raw/profile_cats.json',
].map((p) => new URL(p, import.meta.url));

/** Half a head: the outline's corners from the top middle, down the right side, to the bottom middle. */
const HEADS = {
  // Nekko's own head, made even on both sides.
  classic: [[16, 10], [21, 10], [21, 9], [24, 9], [24, 7], [26, 7], [26, 5], [28, 5], [28, 19], [27, 19], [27, 22], [25, 22], [25, 24], [22, 24], [22, 26], [16, 26]],
  // Small ears folded forward, and round cheeks.
  folded: [[16, 8], [20, 8], [20, 7], [25, 7], [25, 9], [27, 9], [27, 12], [28, 12], [28, 21], [27, 21], [27, 23], [25, 23], [25, 25], [22, 25], [22, 26], [16, 26]],
  // Tall ears and a narrow chin.
  tall: [[16, 11], [20, 11], [20, 9], [22, 9], [22, 6], [24, 6], [24, 4], [28, 4], [28, 17], [27, 17], [27, 20], [25, 20], [25, 23], [22, 23], [22, 25], [20, 25], [20, 26], [16, 26]],
  // Long fur: tufts that stick out at the cheeks.
  fluffy: [[16, 9], [21, 9], [21, 8], [23, 8], [23, 6], [25, 6], [25, 5], [27, 5], [27, 15], [28, 15], [28, 17], [29, 17], [29, 19], [28, 19], [28, 21], [29, 21], [29, 23], [26, 23], [26, 25], [23, 25], [23, 26], [16, 26]],
};

function headMask(half) {
  const pts = [...half, ...half.slice().reverse().map(([x, y]) => [N - x, y])];
  const inside = (x, y) => {
    let hit = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
    }
    return hit;
  };
  return Array.from({ length: N * N }, (_, i) => inside((i % N) + 0.5, Math.floor(i / N) + 0.5));
}

function draw({ head = 'classic', coat, paint }) {
  const mask = headMask(HEADS[head]);
  const at = (x, y) => x >= 0 && y >= 0 && x < N && y < N && mask[y * N + x];
  const cells = new Array(N * N).fill(null);
  const box = (test) => { for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) test(x, y); };
  const near = (x, y, want) => [-1, 0, 1].some((dy) => [-1, 0, 1].some((dx) => at(x + dx, y + dy) === want));
  box((x, y) => { if (at(x, y)) cells[y * N + x] = coat; });
  const fill = (free) => (color, ...rects) => {
    for (const [x0, y0, w, h] of rects) for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (free || at(x, y)) cells[y * N + x] = color;
  };
  const both = (rects) => rects.flatMap(([x, y, w, h]) => [[x, y, w, h], [N - x - w, y, w, h]]);
  const pen = { fur: fill(false), on: fill(true), both };
  paint.under?.(pen);
  // Nekko's 2px line: one cell each side of the edge.
  box((x, y) => { if (at(x, y) ? near(x, y, false) : near(x, y, true)) cells[y * N + x] = 'line'; });
  paint.over?.(pen);
  return layers(cells);
}

/** Cells as one list of [x, y, width, height] per colour, joined into the fewest rows that stay simple. */
function layers(cells) {
  const out = new Map();
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N;) {
      const color = cells[y * N + x];
      let w = 1;
      while (x + w < N && cells[y * N + x + w] === color) w++;
      if (color) {
        const rects = out.get(color) ?? out.set(color, []).get(color);
        const above = rects.find((r) => r[0] === x && r[2] === w && r[1] + r[3] === y);
        if (above) above[3]++;
        else rects.push([x, y, w, 1]);
      }
      x += w;
    }
  }
  return [...out].map(([color, rects]) => ({ color, rects }));
}

const INK = '#1a1a20';
const PINK = '#d27a8c';
const WHITE = '#ffffff';
const nose = (p, color = PINK) => p.on(color, [15, 20, 2, 1]);
const eyes = (p, color, y = 15, h = 3) => p.on(color, ...p.both([[10, y, 2, h]]));

export const CATS = [
  {
    id: 'mochi', name: 'Mochi', trait: 'Calm. Naps between meetings.', head: 'folded', coat: '#f6eee3',
    paint: {
      under: (p) => { p.fur('#e6d3bd', ...p.both([[5, 9, 6, 2], [5, 11, 4, 1]])); },
      over: (p) => {
        p.on(INK, ...p.both([[9, 17, 4, 1], [8, 16, 1, 1], [13, 16, 1, 1]]));
        p.on('#f0b3b0', ...p.both([[7, 19, 3, 2]]));
        nose(p); p.on('tint', [9, 26, 14, 3]); p.on('#f2c75c', [15, 27, 2, 3]);
      },
    },
  },
  {
    id: 'yuzu', name: 'Yuzu', trait: 'Sunny. Says yes first, plans second.', coat: '#ee9a3f',
    paint: {
      under: (p) => { p.fur('#c56f1f', [15, 11, 2, 4], ...p.both([[12, 11, 1, 3], [5, 17, 3, 1], [5, 20, 3, 1]])); p.fur('#fbe3c0', [12, 19, 8, 7]); },
      over: (p) => {
        p.on(INK, ...p.both([[9, 16, 1, 2], [10, 15, 2, 1], [12, 16, 1, 2]]));
        p.on(PINK, [15, 19, 2, 1]); p.on('#7a2f35', [13, 21, 6, 2], [14, 23, 4, 1]); p.on(WHITE, [13, 21, 1, 1], [18, 21, 1, 1]);
        p.on('tint', [16, 5, 2, 5], [18, 3, 5, 3], [19, 6, 3, 1]);
      },
    },
  },
  {
    id: 'sumi', name: 'Sumi', trait: 'Quiet. Notices everything.', head: 'tall', coat: '#2b2838',
    paint: {
      under: (p) => { p.fur('#5a4560', ...p.both([[24, 7, 2, 5]])); },
      over: (p) => {
        p.on('#f5c542', ...p.both([[9, 14, 4, 4]])); p.on(INK, ...p.both([[11, 14, 1, 4]]));
        nose(p, '#8d6076');
        p.on('tint', [8, 25, 16, 3], [21, 28, 3, 2]);
      },
    },
  },
  {
    id: 'miso', name: 'Miso', trait: 'Bookish. Reads the whole manual.', coat: '#a97c50',
    paint: {
      under: (p) => { p.fur('#74502f', [15, 11, 2, 3], ...p.both([[12, 11, 1, 2], [5, 19, 2, 1], [5, 21, 3, 1]])); p.fur('#ecd9bd', [12, 20, 8, 6]); },
      over: (p) => {
        p.on('tint', ...p.both([[7, 13, 7, 1], [7, 19, 7, 1], [7, 14, 1, 5], [13, 14, 1, 5]]), [14, 15, 4, 1]);
        p.on('#fdf6e8', ...p.both([[8, 14, 5, 5]])); p.on(INK, ...p.both([[10, 15, 2, 3]]));
        p.on(PINK, [15, 21, 2, 1]);
      },
    },
  },
  {
    id: 'hana', name: 'Hana', trait: 'Kind. Remembers your birthday.', coat: '#f7d9dc',
    paint: {
      under: (p) => { p.fur('#ffffff', [11, 18, 10, 8]); p.fur('#e9a9b3', ...p.both([[6, 8, 2, 4]])); },
      over: (p) => {
        eyes(p, '#5a2f45', 15, 4); p.on(WHITE, [10, 15, 1, 1], [20, 15, 1, 1]); p.on('#5a2f45', [9, 15, 1, 1], [22, 15, 1, 1]);
        nose(p); p.on('#f0a0ab', ...p.both([[7, 20, 2, 1]]));
        p.on('tint', [22, 5, 3, 9], [19, 8, 9, 3], [20, 6, 7, 7]); p.on('#fbe08a', [22, 8, 3, 3]);
      },
    },
  },
  {
    id: 'pixel', name: 'Pixel', trait: 'Focused. Headphones on, world off.', coat: '#7d8ba1',
    paint: {
      under: (p) => { p.fur('#a9b5c6', [12, 19, 8, 7]); p.fur('#56637a', ...p.both([[6, 8, 2, 4]])); },
      over: (p) => {
        eyes(p, '#c8f7a5', 14, 4); p.on(INK, ...p.both([[10, 15, 2, 2]]));
        nose(p, '#4b3a4a');
        p.on('tint', [9, 5, 14, 2], ...p.both([[7, 6, 3, 2], [5, 8, 2, 4], [2, 12, 4, 8], [6, 13, 1, 6]]));
      },
    },
  },
  {
    id: 'taro', name: 'Taro', trait: 'Proud. Will tell you when you are wrong.', head: 'tall', coat: '#efe0c8',
    paint: {
      under: (p) => { p.fur('#4b362f', ...p.both([[3, 3, 7, 8]]), [11, 16, 10, 10], [12, 14, 8, 2], [9, 18, 14, 5]); },
      over: (p) => {
        p.on('#6cc3f2', ...p.both([[9, 15, 3, 3]])); p.on('#4b362f', ...p.both([[8, 14, 5, 1]])); p.on(INK, ...p.both([[11, 15, 1, 3]]));
        nose(p, '#a77f77');
        p.on('tint', ...p.both([[8, 25, 3, 6], [11, 26, 2, 4], [13, 27, 2, 2]])); p.on('#f2c75c', [15, 26, 2, 4]);
      },
    },
  },
  {
    id: 'goma', name: 'Goma', trait: 'Bold. Always takes the risky branch.', coat: '#c9c6c9',
    paint: {
      under: (p) => { p.fur('#77737c', [8, 10, 2, 1], [6, 18, 1, 2], [9, 22, 2, 1], [21, 22, 1, 1], [24, 19, 2, 1], [13, 24, 2, 1], [19, 24, 1, 1]); p.fur('#77737c', [4, 5, 4, 5]); },
      over: (p) => {
        p.on('#3f8f6b', [10, 15, 2, 3]);
        p.on('tint', [6, 12, 20, 1], [18, 13, 7, 5], [19, 18, 5, 1]); p.on(INK, [20, 14, 3, 3]);
        nose(p); p.on(INK, [14, 22, 5, 1], [19, 21, 1, 1]); p.on(WHITE, [17, 23, 1, 1]);
      },
    },
  },
  {
    id: 'biscuit', name: 'Biscuit', trait: 'Cosy. Bald, and always cold.', head: 'tall', coat: '#e8b9a4',
    paint: {
      under: (p) => { p.fur('#f7d8cb', ...p.both([[5, 11, 2, 5]])); p.fur('#c78f7b', ...p.both([[6, 20, 3, 1], [8, 22, 2, 1]])); },
      over: (p) => {
        eyes(p, '#3d6f8f', 15, 3); p.on(INK, ...p.both([[11, 15, 1, 3]]));
        nose(p, '#a65b57');
        p.on('tint', [9, 6, 14, 6], [11, 4, 10, 2]); p.on('line', [8, 11, 16, 2]); p.on('tint', [14, 2, 4, 2]);
      },
    },
  },
  {
    id: 'yuki', name: 'Yuki', trait: 'Gentle. One blue eye, one gold.', head: 'fluffy', coat: '#fbfbff',
    paint: {
      under: (p) => { p.fur('#d5dcec', [12, 10, 2, 2], [15, 10, 2, 3], [18, 10, 2, 2], ...p.both([[5, 19, 3, 1], [6, 21, 3, 1]])); p.fur('#f2bcc4', ...p.both([[7, 8, 1, 3]])); },
      over: (p) => {
        p.on('#3f9be0', [10, 15, 2, 4]); p.on('#e0a021', [20, 15, 2, 4]); nose(p);
        p.on('tint', [6, 25, 20, 4], [8, 29, 4, 2]);
      },
    },
  },
  {
    id: 'tora', name: 'Tora', trait: 'Fierce. Finishes what it starts.', coat: '#f0b04a',
    paint: {
      under: (p) => { p.fur('#2b2126', ...p.both([[5, 16, 4, 1], [5, 19, 3, 1], [5, 22, 5, 1], [4, 5, 3, 3]])); p.fur('#fff3dc', [11, 19, 10, 7]); },
      over: (p) => {
        p.on(INK, ...p.both([[9, 15, 1, 1], [10, 15, 2, 3], [12, 16, 1, 2]]));
        nose(p); p.on(INK, [14, 22, 4, 1]); p.on(WHITE, [14, 23, 1, 1], [17, 23, 1, 1]);
        p.on('tint', [5, 11, 22, 3], [28, 11, 3, 2], [28, 14, 2, 3]); p.on(WHITE, [15, 11, 2, 3]);
      },
    },
  },
  {
    id: 'luna', name: 'Luna', trait: 'Dreamy. Best ideas after midnight.', head: 'fluffy', coat: '#4b4570',
    paint: {
      under: (p) => { p.fur('#6c659a', [11, 20, 10, 6], ...p.both([[7, 8, 1, 3]])); },
      over: (p) => {
        p.on('#d9d2ff', ...p.both([[9, 16, 4, 2]])); p.on('#2b2745', ...p.both([[10, 16, 2, 2]])); p.on('#8d86bd', ...p.both([[8, 15, 6, 1]]));
        nose(p, '#c79bd0');
        p.on('tint', [15, 7, 3, 1], [14, 8, 2, 1], [13, 9, 2, 3], [14, 12, 2, 1], [15, 13, 4, 1], [18, 12, 2, 1]);
      },
    },
  },
];

/** The icons profiles wore before these cats, in their old order: each now draws the cat at its place here. */
const BEFORE = ['lucide', 'tabler', 'mingcute-fill', 'mingcute-line', 'boxicons', 'boxicons-filled', 'griddy-icons-filled', 'iconaut', 'iconmind-outline-bold',
  'kineticons', 'tdesign-filled', 'tdesign', 'vadivam', 'doodle-icons', 'andrsrxn', 'withicons-sketch', 'uix-solid', 'coolicons-fill-round'];

export function profileCats() {
  return CATS.map(({ id, name, trait, ...art }, i) => ({ id, name, trait, was: BEFORE.filter((_, n) => n % CATS.length === i), layers: draw(art) }));
}

/** One cat a line, so a changed drawing is one changed line. */
export const text = () => `[\n${profileCats().map((c) => `  ${JSON.stringify(c)}`).join(',\n')}\n]\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const want = text();
  const stale = OUTPUTS.filter((f) => { try { return readFileSync(f, 'utf8') !== want; } catch { return true; } });
  if (process.argv.includes('--check')) {
    if (stale.length) { console.error(`Out of date, run node scripts/build-profile-cats.mjs:\n${stale.map((f) => fileURLToPath(f)).join('\n')}`); process.exit(1); }
  } else for (const f of stale) writeFileSync(f, want);
}
