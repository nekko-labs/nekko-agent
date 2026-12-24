import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { changed, fromB64url, liveCipher, toB64url } from './live-share.js';

/** scripts/fixtures/live-share-v1-vector.json is what the phones read too (docs/library-live-protocol.md). */
const v = JSON.parse(readFileSync(new URL('../../../scripts/fixtures/live-share-v1-vector.json', import.meta.url), 'utf8')) as {
  share: string; key: string; epoch: string;
  doc: { nonce: string; lineage: string; update: string; data: string; text: string };
  edit: { nonce: string; update: string; data: string; text: string };
  cursor: { nonce: string; plain: string; data: string; anchor: number; head: number };
};
const joined = (a: Uint8Array, b: Uint8Array) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };

describe('live editing frames', () => {
  it('seal to the published bytes, and open to the published text and places', async () => {
    const c = await liveCipher(v.share, v.key);
    const lineage = fromB64url(v.doc.lineage);
    const doc = new Y.Doc();
    for (const f of [v.doc, v.edit]) {
      const plain = joined(lineage, fromB64url(f.update));
      expect(await c.seal('doc', v.epoch, plain, fromB64url(f.nonce))).toBe(f.data);
      const opened = await c.open('doc', v.epoch, f.data);
      expect(toB64url(opened)).toBe(toB64url(plain));
      Y.applyUpdate(doc, opened.subarray(16));
      expect(doc.getText('text').toString()).toBe(f.text);
    }
    expect(await c.seal('cursor', v.epoch, new TextEncoder().encode(v.cursor.plain), fromB64url(v.cursor.nonce))).toBe(v.cursor.data);
    const { a, h } = JSON.parse(new TextDecoder().decode(await c.open('cursor', v.epoch, v.cursor.data))) as { a: string; h: string };
    const at = (s: string) => Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(fromB64url(s)), doc)?.index;
    expect([at(a), at(h)]).toEqual([v.cursor.anchor, v.cursor.head]);
  });
  it('open only as the kind, share and room they were sealed for', async () => {
    const c = await liveCipher(v.share, v.key);
    await expect(c.open('cursor', v.epoch, v.doc.data)).rejects.toThrow();
    await expect(c.open('doc', 'another-room', v.doc.data)).rejects.toThrow();
    await expect((await liveCipher('another-share', v.key)).open('doc', v.epoch, v.doc.data)).rejects.toThrow();
    await expect((await liveCipher(v.share, toB64url(new Uint8Array(32)))).open('doc', v.epoch, v.doc.data)).rejects.toThrow();
  });
});

describe('what an edit changed', () => {
  it('is one stretch, and never half of a character', () => {
    expect(changed('same', 'same')).toBeNull();
    expect(changed('one two', 'one big two')).toEqual({ at: 4, remove: 0, insert: 'big ' });
    expect(changed('aaa', 'aa')).toEqual({ at: 2, remove: 1, insert: '' });
    // 🐈 and 🐕 share their first half; 🐈 and 🀈 their second.
    expect(changed('🐈', '🐕')).toEqual({ at: 0, remove: 2, insert: '🐕' });
    expect(changed('x🐈', 'x🀈')).toEqual({ at: 1, remove: 2, insert: '🀈' });
  });
});
