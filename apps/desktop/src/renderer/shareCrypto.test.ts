import { createDecipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fromB64url, openSealed, sealFile } from './shareCrypto.js';

// The format the website opens too (apps/website/share.js); the vector pins it for both.
const vector = JSON.parse(readFileSync(new URL('../../../../scripts/fixtures/share-v1-vector.json', import.meta.url), 'utf8'));
const text = new TextEncoder().encode(vector.text);

describe('share format v1', () => {
  it('seals to the pinned vector with a pinned key and nonce', async () => {
    const { blob, key } = await sealFile({ name: vector.name, type: vector.type, bytes: text }, { key: fromB64url(vector.key), nonce: fromB64url(vector.nonce) });
    expect(key).toBe(vector.key);
    expect(blob).toBe(vector.blob);
  });

  it('is plain AES-256-GCM that another implementation opens', () => {
    const b = Buffer.from(vector.blob, 'base64url');
    expect(b[0]).toBe(1);
    const d = createDecipheriv('aes-256-gcm', Buffer.from(vector.key, 'base64url'), b.subarray(1, 13));
    d.setAuthTag(b.subarray(b.length - 16));
    const plain = Buffer.concat([d.update(b.subarray(13, b.length - 16)), d.final()]);
    const len = plain.readUInt32BE(0);
    expect(JSON.parse(plain.subarray(4, 4 + len).toString())).toEqual({ n: vector.name, t: vector.type });
    expect(plain.subarray(4 + len).toString()).toBe(vector.text);
  });

  it('round-trips with a fresh key and refuses a wrong key or a changed byte', async () => {
    const bytes = Uint8Array.from({ length: 70000 }, (_, i) => i % 251);
    const { blob, key } = await sealFile({ name: 'a.png', type: 'image/png', bytes });
    const back = await openSealed(blob, key);
    expect(back.name).toBe('a.png');
    expect(Buffer.from(back.bytes).equals(Buffer.from(bytes))).toBe(true);
    await expect(openSealed(blob, (await sealFile({ name: 'x', type: 'x', bytes: new Uint8Array() })).key)).rejects.toThrow();
    const changed = Buffer.from(blob, 'base64url');
    changed[40] ^= 1;
    await expect(openSealed(changed.toString('base64url'), key)).rejects.toThrow();
  });
});
