/**
 * Sealing a shared Library file (#4485, decision 0100). The app seals the file
 * with a fresh 256-bit key; Nekko Cloud stores only the sealed bytes, and the
 * key travels in the link's #fragment (`#k=<base64url>`), which no browser
 * sends to a server. nekkoagent.com/s/<id> opens it with the same format
 * (apps/website/share.js); scripts/fixtures/share-v1-vector.json pins both.
 *
 * Format v1:  0x01 | nonce (12) | AES-256-GCM(plaintext) with its 16-byte tag
 * plaintext:  header length (4, big-endian) | header JSON {"n": name, "t": type} | file bytes
 */

const VERSION = 1;
const NONCE = 12;

export interface SharedFile { name: string; type: string; bytes: Uint8Array }

export const b64url = (bytes: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const fromB64url = (text: string): Uint8Array => {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
};

const aes = (raw: Uint8Array, use: KeyUsage) => crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, [use]);

/** Seals `file`; the key and nonce are fresh unless a test pins them. */
export async function sealFile(file: SharedFile, pinned?: { key: Uint8Array; nonce: Uint8Array }): Promise<{ blob: string; key: string }> {
  const key = pinned?.key ?? crypto.getRandomValues(new Uint8Array(32));
  const nonce = pinned?.nonce ?? crypto.getRandomValues(new Uint8Array(NONCE));
  const header = new TextEncoder().encode(JSON.stringify({ n: file.name, t: file.type }));
  const plain = new Uint8Array(4 + header.length + file.bytes.length);
  new DataView(plain.buffer).setUint32(0, header.length);
  plain.set(header, 4);
  plain.set(file.bytes, 4 + header.length);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce as BufferSource }, await aes(key, 'encrypt'), plain));
  const out = new Uint8Array(1 + NONCE + sealed.length);
  out[0] = VERSION;
  out.set(nonce, 1);
  out.set(sealed, 1 + NONCE);
  return { blob: b64url(out), key: b64url(key) };
}

/** Opens a sealed share with the key from its link; throws on a wrong key, a changed byte or an unknown version. */
export async function openSealed(blob: string, key: string): Promise<SharedFile> {
  const bytes = fromB64url(blob);
  if (bytes[0] !== VERSION || bytes.length < 1 + NONCE + 16) throw new Error('Not a share this version can open');
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(1, 1 + NONCE) as BufferSource }, await aes(fromB64url(key), 'decrypt'), bytes.subarray(1 + NONCE) as BufferSource));
  const len = new DataView(plain.buffer, plain.byteOffset).getUint32(0);
  const header = JSON.parse(new TextDecoder().decode(plain.subarray(4, 4 + len))) as { n: string; t: string };
  return { name: header.n, type: header.t, bytes: plain.slice(4 + len) };
}

/** A digest of the bytes, to tell whether the shared copy is older than the file. */
export async function digest(bytes: Uint8Array): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)));
}
