import { createHash } from 'node:crypto';
import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import { qrMatrix, qrSvgUrl, type QrLevel } from './qr.js';

/** What a camera reads: the code drawn at 3 px a module with a quiet zone. */
function read(m: boolean[][]): string | undefined {
  const scale = 3;
  const side = (m.length + 8) * scale;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      if (m[Math.floor(y / scale) - 4]?.[Math.floor(x / scale) - 4]) pixels.fill(0, (y * side + x) * 4, (y * side + x) * 4 + 3);
    }
  }
  return jsQR(pixels, side, side)?.data;
}

const hash = (m: boolean[][]) => createHash('sha256').update(m.map((row) => row.map(Number).join('')).join('\n')).digest('hex').slice(0, 16);

describe('QR codes', () => {
  it.each([
    ['a pairing link', 'nekko-agent-pair:v1?relay=wss%3A%2F%2Fnekko-agent-relay.fly.dev&code=7QK4M2XA&key=BPz3n0b1Yy5m8Wc-2kT_9uLr6VqE4sHdJfXoGa7iNwU&name=Studio%20PC', 'L'],
    ['a recovery key', Array.from({ length: 11 }, () => 'A7K2M').join('-'), 'M'],
    ['a one-time code setup', 'otpauth://totp/Nekko%20Agent:studio?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Nekko%20Agent&algorithm=SHA1&digits=6&period=30', 'M'],
    ['other alphabets', 'コンピューター · café 🐈', 'M'],
  ] as [string, string, QrLevel][])('reads back %s', (_, text, level) => {
    expect(read(qrMatrix(text, level))).toBe(text);
  });

  it('reads back at every mask and across sizes', () => {
    for (let mask = 0; mask < 8; mask++) expect(read(qrMatrix(`mask ${mask}`, 'M', mask)), String(mask)).toBe(`mask ${mask}`);
    for (const level of ['L', 'M'] as const) {
      for (const length of [1, 17, 18, 60, 154, 155, 400, 900, 1700]) {
        const text = 'nekko/'.repeat(300).slice(0, length);
        expect(read(qrMatrix(text, level)), `${level} ${length}`).toBe(text);
      }
    }
  });

  // Fingerprints of codes that matched the `qrcode` package module for module when it was replaced (all 40 versions, both levels).
  it('keeps the smallest and largest codes unchanged', () => {
    expect(qrMatrix('A', 'L', 0)).toHaveLength(21);
    expect(qrMatrix('x'.repeat(2953), 'L', 3)).toHaveLength(177);
    expect(qrMatrix('x'.repeat(2331), 'M', 3)).toHaveLength(177);
    expect([hash(qrMatrix('A', 'L', 0)), hash(qrMatrix('x'.repeat(2953), 'L', 3)), hash(qrMatrix('x'.repeat(2331), 'M', 3))]).toMatchInlineSnapshot(`
      [
        "5e1a9fea9a5a47a5",
        "23ccd5cfb44b42f0",
        "6e4c10d9089c60c4",
      ]
    `);
    expect(() => qrMatrix('x'.repeat(2954), 'L')).toThrow(/too long/);
  });

  it('draws an SVG with its margin that never repeats the text', () => {
    const url = qrSvgUrl('A7K2M-<secret>', { level: 'M', margin: 2 });
    const svg = decodeURIComponent(url.slice(url.indexOf(',') + 1));
    expect(url).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    expect(svg).toContain('viewBox="0 0 25 25"');
    expect(svg).toContain('M2 2h7v1H2z');
    expect(svg).not.toContain('secret');
  });
});
