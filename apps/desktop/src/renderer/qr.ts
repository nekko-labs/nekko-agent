/**
 * QR codes (ISO/IEC 18004), versions 1 to 40 at error correction L or M, for
 * the few codes the app shows: pairing links, recovery keys and one-time-code
 * setup. Text that fits QR's 45-character set (a recovery key) is packed in it,
 * which makes a smaller code; everything else goes in as UTF-8 bytes.
 */
export type QrLevel = 'L' | 'M';

/** Per version, from the standard: error correction codewords in each block, and how many blocks. */
const EC_WORDS: Record<QrLevel, number[]> = {
  L: [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  M: [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
};
const BLOCKS: Record<QrLevel, number[]> = {
  L: [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  M: [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
};
const LEVEL_BITS: Record<QrLevel, number> = { L: 1, M: 0 };
const ALPHANUMERIC = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

/** Row and column centres of the alignment squares. */
function alignment(version: number): number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const last = version * 4 + 10;
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  return [6, ...Array.from({ length: count - 1 }, (_, i) => last - step * (count - 2 - i))];
}

/** Data and error correction codewords a version holds. */
function codewords(version: number): number {
  const size = version * 4 + 17;
  const n = alignment(version).length;
  // Everything but the finders, timing lines, alignment squares, format and version bits.
  let modules = size * size - 3 * 64 - 2 * (size - 16) - 31;
  if (n) modules -= (n * n - 3) * 25 - (n - 2) * 2 * 5;
  if (version >= 7) modules -= 36;
  return modules >> 3;
}

/** Multiply in GF(256) with QR's polynomial, x^8 + x^4 + x^3 + x^2 + 1. */
function multiply(a: number, b: number): number {
  let out = 0;
  for (; b; b >>= 1) {
    if (b & 1) out ^= a;
    a = (a << 1) ^ (a & 0x80 ? 0x11d : 0);
  }
  return out;
}

/** The Reed-Solomon generator of `degree`, without its leading 1. */
function generator(degree: number): number[] {
  let poly = [1];
  for (let i = 0, root = 1; i < degree; i++, root = multiply(root, 2)) {
    poly = [...poly, 0].map((c, j) => c ^ (j ? multiply(poly[j - 1], root) : 0));
  }
  return poly.slice(1);
}

function errorCorrection(data: number[], gen: number[]): number[] {
  const rest = new Array<number>(gen.length).fill(0);
  for (const byte of data) {
    const factor = byte ^ rest.shift()!;
    rest.push(0);
    gen.forEach((c, i) => { rest[i] ^= multiply(c, factor); });
  }
  return rest;
}

/** `value` followed by its BCH check bits. */
function withCheck(value: number, bits: number, poly: number): number {
  let rest = value << bits;
  for (let i = 31 - Math.clz32(rest); rest && i >= bits; i = 31 - Math.clz32(rest)) rest ^= poly << (i - bits);
  return (value << bits) | rest;
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** How hard a pattern is to scan, by the standard's four rules. Lower is better. */
function penalty(m: boolean[][]): number {
  const size = m.length;
  let score = 0;
  let dark = 0;
  for (const at of [(i: number, j: number) => m[i][j], (i: number, j: number) => m[j][i]]) {
    for (let i = 0; i < size; i++) {
      let run = 0;
      let last = 0; // the last 11 modules, as bits
      for (let j = 0; j < size; j++) {
        run = j && at(i, j) === at(i, j - 1) ? run + 1 : 1;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
        last = ((last << 1) | Number(at(i, j))) & 0x7ff;
        // Looks like a finder with its quiet side.
        if (j >= 10 && (last === 0x5d0 || last === 0x05d)) score += 40;
      }
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (m[y][x]) dark++;
      if (x && y && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x] && m[y][x] === m[y - 1][x - 1]) score += 3;
    }
  }
  return score + Math.floor(Math.abs((dark * 20) / (size * size) - 10)) * 10;
}

/** The code as rows of modules, true for dark, without a margin. `mask` (0 to 7) is chosen when left out. */
export function qrMatrix(text: string, level: QrLevel, mask?: number): boolean[][] {
  const alphanumeric = [...text].every((c) => ALPHANUMERIC.includes(c));
  const bytes = alphanumeric ? [] : [...new TextEncoder().encode(text)];
  const count = alphanumeric ? text.length : bytes.length;
  const payload = alphanumeric ? Math.floor(count / 2) * 11 + (count % 2) * 6 : count * 8;
  const countBits = (v: number) => (alphanumeric ? (v < 10 ? 9 : v < 27 ? 11 : 13) : v < 10 ? 8 : 16);
  const capacity = (v: number) => codewords(v) - EC_WORDS[level][v - 1] * BLOCKS[level][v - 1];
  let version = 1;
  while (version <= 40 && 4 + countBits(version) + payload > capacity(version) * 8) version++;
  if (version > 40) throw new Error('This text is too long for a QR code.');

  // The data: mode, length, text, then the standard's filler.
  const bits: number[] = [];
  const push = (value: number, length: number) => { for (let i = length - 1; i >= 0; i--) bits.push((value >> i) & 1); };
  push(alphanumeric ? 2 : 4, 4);
  push(count, countBits(version));
  if (alphanumeric) {
    for (let i = 0; i + 1 < count; i += 2) push(ALPHANUMERIC.indexOf(text[i]) * 45 + ALPHANUMERIC.indexOf(text[i + 1]), 11);
    if (count % 2) push(ALPHANUMERIC.indexOf(text[count - 1]), 6);
  }
  for (const b of bytes) push(b, 8);
  const room = capacity(version) * 8;
  push(0, Math.min(4, room - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < room; pad ^= 0xec ^ 0x11) push(pad, 8);
  const data = Array.from({ length: room / 8 }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((a, b) => (a << 1) | b, 0));

  // Split into blocks (the later ones may be one longer), then interleave them.
  const n = BLOCKS[level][version - 1];
  const short = Math.floor(data.length / n);
  const shortBlocks = n - (data.length % n);
  const gen = generator(EC_WORDS[level][version - 1]);
  const blocks = Array.from({ length: n }, (_, i) => {
    const start = i * short + Math.max(0, i - shortBlocks);
    return data.slice(start, start + short + (i < shortBlocks ? 0 : 1));
  });
  const checks = blocks.map((b) => errorCorrection(b, gen));
  const stream: number[] = [];
  for (let i = 0; i <= short; i++) for (const b of blocks) if (i < b.length) stream.push(b[i]);
  for (let i = 0; i < gen.length; i++) for (const c of checks) stream.push(c[i]);

  // The fixed patterns.
  const size = version * 4 + 17;
  const m = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (x: number, y: number, dark: boolean) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    m[y][x] = dark;
    fixed[y][x] = true;
  };
  for (let i = 0; i < size; i++) {
    set(i, 6, i % 2 === 0);
    set(6, i, i % 2 === 0);
  }
  // Rings around a centre: the finders (with their quiet ring) and the alignment squares.
  const square = (cx: number, cy: number, radius: number, light: number[]) => {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) set(cx + dx, cy + dy, !light.includes(Math.max(Math.abs(dx), Math.abs(dy))));
    }
  };
  for (const [x, y] of [[3, 3], [size - 4, 3], [3, size - 4]]) square(x, y, 4, [2, 4]);
  const centres = alignment(version);
  const end = centres.at(-1);
  for (const x of centres) {
    for (const y of centres) {
      const onFinder = (x === 6 && y === 6) || (x === 6 && y === end) || (x === end && y === 6);
      if (!onFinder) square(x, y, 2, [1]);
    }
  }
  if (version >= 7) {
    const info = withCheck(version, 12, 0x1f25);
    for (let i = 0; i < 18; i++) {
      const dark = ((info >> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, dark);
      set(b, a, dark);
    }
  }
  /** Level and mask, written twice beside the finders, and the one module that is always dark. */
  const format = (chosen: number) => {
    const info = withCheck((LEVEL_BITS[level] << 3) | chosen, 10, 0x537) ^ 0x5412;
    for (let i = 0; i < 15; i++) {
      const dark = ((info >> i) & 1) === 1;
      set(8, i < 6 ? i : i < 8 ? i + 1 : size - 15 + i, dark);
      set(i < 8 ? size - 1 - i : i === 8 ? 7 : 14 - i, 8, dark);
    }
    set(8, size - 8, true);
  };
  format(0);

  // The data runs up and down in two-module columns from the right, skipping the timing column.
  let next = 0;
  for (let right = size - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i++) {
      const y = up ? size - 1 - i : i;
      for (const x of [right, right - 1]) {
        if (fixed[y][x]) continue;
        m[y][x] = ((stream[next >> 3] ?? 0) >> (7 - (next & 7)) & 1) === 1;
        next++;
      }
    }
  }

  const masked = (chosen: number) => {
    format(chosen);
    return m.map((row, y) => row.map((dark, x) => (fixed[y][x] ? dark : dark !== MASKS[chosen](x, y))));
  };
  if (mask !== undefined) return masked(mask);
  return MASKS.map((_, i) => masked(i)).map((c) => ({ c, score: penalty(c) })).reduce((a, b) => (b.score < a.score ? b : a)).c;
}

/** The code as an SVG data URL, black on white with `margin` light modules around it: sharp at any size. */
export function qrSvgUrl(text: string, { level, margin }: { level: QrLevel; margin: number }): string {
  const m = qrMatrix(text, level);
  const size = m.length + margin * 2;
  let path = '';
  m.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      const from = x;
      while (row[x + 1]) x++;
      path += `M${from + margin} ${y + margin}h${x - from + 1}v1H${from + margin}z`;
    }
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${size}v${size}H0z"/><path d="${path}"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
