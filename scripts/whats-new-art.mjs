// The dot-matrix scenes on the What's new page (spec/brand/whats-new-page.md):
// one small picture per headliner, drawn here as lit dots so the page needs no
// image files. Decorative, so every scene is hidden from screen readers.

const HEIGHT = 15;

/** A board of dots: `on` is the light plum, `hi` the mint accent, `dim` a half-lit dot. */
function board(width) {
  const dots = { on: new Set(), hi: new Set(), dim: new Set() };
  const dot = (x, y, tone = 'on') => {
    if (x < 0 || y < 0 || x >= width || y >= HEIGHT) return;
    for (const set of Object.values(dots)) set.delete(`${x} ${y}`);
    dots[tone].add(`${x} ${y}`);
  };
  const fill = (x, y, w, h, tone) => {
    for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) dot(x + i, y + j, tone);
  };
  const box = (x, y, w, h, tone) => {
    fill(x, y, w, 1, tone);
    fill(x, y + h - 1, w, 1, tone);
    fill(x, y, 1, h, tone);
    fill(x + w - 1, y, 1, h, tone);
  };
  const sprite = (x, y, rows, tone) => rows.forEach((row, j) => [...row].forEach((c, i) => c === '#' && dot(x + i, y + j, tone)));
  return { width, dots, dot, fill, box, sprite };
}

const NEKKO = ['#.........#', '##.......##', '#.#######.#', '#.........#', '#..#...#..#', '#.#.#.#.#.#', '#.........#', '.#...#...#.', '..#######..'];
const TICK = ['....#', '...#.', '#.#..', '.#...'];

const SCENES = {
  // A list with its first item ticked, and Nekko beside it.
  'next-up': () => {
    const b = board(72);
    [30, 22, 26].forEach((length, i) => {
      const y = 1 + i * 5;
      if (i === 0) b.sprite(3, y - 1, TICK, 'hi');
      else b.box(3, y - 1, 4, 4, 'on');
      b.fill(11, y, length, 1, i === 0 ? 'dim' : 'on');
      b.fill(11, y + 2, Math.round(length * 0.55), 1, 'dim');
    });
    b.sprite(54, 3, NEKKO, 'on');
    return b;
  },
  // Shelves of cards, one of them just added.
  marketplace: () => {
    const b = board(44);
    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < 4; col++) {
        const [x, y] = [4 + col * 10, 1 + row * 7];
        const added = row === 0 && col === 2;
        b.box(x, y, 7, 6, added ? 'hi' : 'on');
        if (added) {
          b.fill(x + 2, y + 2, 3, 1, 'hi');
          b.fill(x + 3, y + 1, 1, 4, 'hi');
        } else b.fill(x + 2, y + 2, 3, 2, 'dim');
      }
    }
    return b;
  },
  // Three computers on one line, the middle one taking the work.
  fleet: () => {
    const b = board(44);
    [[2, 'on'], [16, 'hi'], [30, 'on']].forEach(([x, tone]) => {
      b.box(x, 2, 12, 8, tone);
      b.fill(x + 5, 10, 2, 1, tone);
      b.fill(x + 3, 11, 6, 1, tone);
      b.fill(x + 3, 4, x === 16 ? 6 : 4, 1, x === 16 ? 'hi' : 'dim');
      b.fill(x + 3, 6, x === 16 ? 4 : 2, 1, x === 16 ? 'hi' : 'dim');
    });
    b.dot(14, 6, 'dim');
    b.dot(15, 6, 'dim');
    b.dot(28, 6, 'dim');
    b.dot(29, 6, 'dim');
    b.fill(7, 13, 30, 1, 'dim');
    return b;
  },
  // A sound wave, the part being read in mint.
  voice: () => {
    const b = board(44);
    [1, 2, 4, 3, 5, 7, 4, 6, 3, 5, 6, 7, 5, 3, 4, 6, 2, 4, 3, 1, 2].forEach((h, i) => {
      b.fill(2 + i * 2, 7 - (h - 1), 1, h * 2 - 1, i < 9 ? 'hi' : i < 17 ? 'on' : 'dim');
    });
    return b;
  },
  // Three disks, each with room given back.
  storage: () => {
    const b = board(44);
    [[17, 14], [23, 7], [9, 20]].forEach(([used, freed], i) => {
      const y = 1 + i * 5;
      b.fill(3, y, 38, 3, 'dim');
      b.fill(3, y, used, 3, 'on');
      b.fill(3 + used, y, freed, 3, 'hi');
    });
    return b;
  },
};

/** The scenes a highlight's `art` may name. */
export const ART = Object.keys(SCENES);

/** The unlit dots, defined once per page and used by every scene. */
export const ART_DEFS =
  '<svg class="art-defs" width="0" height="0" aria-hidden="true"><defs><pattern id="led-off" width="1" height="1" patternUnits="userSpaceOnUse"><circle class="led-off" cx="0.5" cy="0.5" r="0.34" /></pattern></defs></svg>';

// A lit dot is a zero-length line with a round cap, the shortest way to write a circle.
const path = (set, tone) => (set.size ? `<path class="led-${tone}" d="${[...set].map((at) => `M${at}h0`).join('')}" transform="translate(0.5 0.5)" />` : '');

export function artSvg(name) {
  const { width, dots } = SCENES[name]();
  return `<svg class="art" viewBox="-1 -1 ${width + 2} ${HEIGHT + 2}" aria-hidden="true"><rect width="${width}" height="${HEIGHT}" fill="url(#led-off)" />${Object.entries(dots)
    .map(([tone, set]) => path(set, tone))
    .join('')}</svg>`;
}
