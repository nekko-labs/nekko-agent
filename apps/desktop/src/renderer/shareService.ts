/**
 * Sharing a Library file with other people (#4485): read it, seal it
 * (shareCrypto.ts), send the sealed bytes to Nekko Cloud through the engine's
 * `cloud:api` proxy, and remember on this computer which share a path is, with
 * the key, so Copy link gives the same link every time. Nekko Cloud never
 * sees the key; the link carries it after `#`.
 */
import { digest, fromB64url, sealFile, type SharedFile } from './shareCrypto.js';

export type Access = 'people' | 'org' | 'link';
export type Role = 'viewer' | 'editor';
export interface Person { email: string; name: string | null; role: Role; openedAt?: string | null }
export interface Org { id: string; name: string }
export interface ShareDetail {
  feedback?: boolean; hosted?: boolean;
  id: string; revision: number; updatedAt: string; deletedAt: string | null;
  access: Access; linkRole: Role; org: Org | null; people: Person[]; emailed?: number;
}
export interface Suggestion { email: string; name: string | null; org: string | null }

/** Where a share opens; the key goes after `#k=`. */
export const SHARE_SITE = 'https://app.nekkoagent.com/s/';
export const shareLink = (r: { id: string; key: string }) => `${SHARE_SITE}${encodeURIComponent(r.id)}#k=${encodeURIComponent(r.key)}`;

/** What this computer remembers about one shared path. */
export interface ShareRecord { id: string; key: string; revision: number; digest: string; updatedAt: string }
const STORE = 'nekko.shares.v1';

function records(): Record<string, ShareRecord> {
  try { return JSON.parse(localStorage.getItem(STORE) ?? '{}') as Record<string, ShareRecord>; } catch { return {}; }
}
export function shareRecord(path: string): ShareRecord | null { return records()[path] ?? null; }
/** The file on this computer a share was made from, when this computer made it. */
export function pathForShare(id: string): string | null {
  return Object.entries(records()).find(([, rec]) => rec.id === id)?.[0] ?? null;
}
/** One change to the shares at a time, across this app's windows, so two never send the same save. */
const oneAtATime = <T>(run: () => Promise<T>): Promise<T> =>
  (globalThis.navigator?.locks ? navigator.locks.request('nekko.shares', run) as Promise<T> : run());

/** Drops what this computer knows about a share that is gone, so the file can be shared again. */
export function forgetShare(path: string) { remember(path, null); }
function remember(path: string, rec: ShareRecord | null) {
  const all = records();
  if (rec) all[path] = rec; else delete all[path];
  try { localStorage.setItem(STORE, JSON.stringify(all)); } catch { /* storage blocked: the share still exists in Nekko Cloud */ }
}

const TYPES: Record<string, string> = {
  html: 'text/html', htm: 'text/html', md: 'text/markdown', markdown: 'text/markdown', txt: 'text/plain', csv: 'text/csv',
  json: 'application/json', svg: 'image/svg+xml', mmd: 'text/plain', mermaid: 'text/plain', css: 'text/css', js: 'text/javascript',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
};
const nameOf = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

/** Why a file can't be shared, in words for the panel. */
export class ShareError extends Error {}

/** The file's bytes as Library can read them: text up to 1 MB, pictures up to 8 MB. */
export async function readForShare(path: string): Promise<SharedFile> {
  const name = nameOf(path);
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  const type = TYPES[ext];
  if (!type) throw new ShareError('This kind of file can’t be shared yet. Pages, documents, designs, data and pictures can.');
  const file = await window.nekko.readFile(path);
  if (type.startsWith('image/') && type !== 'image/svg+xml') {
    const url = file.imageDataUrl;
    if (!url) throw new ShareError('This picture is too large to share.');
    return { name, type, bytes: fromDataUrl(url) };
  }
  if (file.binary) throw new ShareError('This file can’t be shared yet.');
  if (file.truncated) throw new ShareError('This file is over 1 MB, too large to share yet.');
  return { name, type, bytes: new TextEncoder().encode(file.content) };
}
const fromDataUrl = (url: string) => {
  const s = atob(url.slice(url.indexOf(',') + 1));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

const api = <T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown) =>
  window.nekko.cloudApi(method, path, body) as Promise<T>;

/** Shares `path` for the first time with the access chosen, and remembers it. */
export async function createShare(path: string, general: { feedback?: boolean; access: Access; linkRole: Role; orgId?: string | null }): Promise<ShareRecord> {
  const file = await readForShare(path);
  const { blob, key } = await sealFile(file);
  const made = await api<{ id: string; revision: number }>('POST', '/v1/shares', { blob, access: general.access, linkRole: general.linkRole, ...(general.feedback !== undefined ? { feedback: general.feedback } : {}), ...(general.orgId ? { orgId: general.orgId } : {}) });
  const rec = { id: made.id, key, revision: made.revision, digest: await digest(file.bytes), updatedAt: new Date().toISOString() };
  remember(path, rec);
  return rec;
}

/**
 * Brings the shared copy up to the file as it is now, as a new version with the
 * same link and key. Nothing is sent when the file has not changed.
 */
export const refreshShare = (path: string) => oneAtATime(() => refresh(path));
async function refresh(path: string): Promise<ShareRecord | null> {
  const rec = shareRecord(path);
  if (!rec) return null;
  const file = await readForShare(path);
  const now = await digest(file.bytes);
  if (now === rec.digest) return rec;
  const { blob } = await sealFile(file, { key: fromB64url(rec.key), nonce: crypto.getRandomValues(new Uint8Array(12)) });
  let revision = rec.revision;
  try {
    revision = (await api<{ revision: number }>('PUT', `/v1/shares/${rec.id}`, { blob, revision })).revision;
  } catch (e) {
    // Someone with Can edit saved a version since: put this one on top of theirs.
    const current = await api<ShareDetail>('GET', `/v1/shares/${rec.id}`).catch(() => null);
    if (current?.deletedAt) { forgetShare(path); throw new ShareError('This file is no longer shared. Share it again for a new link.'); }
    if (!current || current.revision === revision) throw e;
    revision = (await api<{ revision: number }>('PUT', `/v1/shares/${rec.id}`, { blob, revision: current.revision })).revision;
  }
  const next = { ...rec, revision, digest: now, updatedAt: new Date().toISOString() };
  remember(path, next);
  return next;
}

let timer: ReturnType<typeof setTimeout> | undefined;
/**
 * Brings every shared copy up to its file once saves have paused for `wait` ms.
 * A failure waits for the next time; Share says what is wrong.
 * shortcut: reads every shared file each time, fine for dozens; watch the files if people share hundreds.
 */
export function refreshSharesSoon(wait = 1000): void {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    for (const path of Object.keys(records())) await refreshShare(path).catch(() => {});
  }, wait);
}

/** Keeps shared copies up to date: after each finished reply, and when you come back from another app. */
export function startShareRefresh(): () => void {
  const soon = () => refreshSharesSoon();
  const off = window.nekko.onAgentEvent((e) => { if (e.type === 'done') soon(); });
  window.addEventListener('focus', soon);
  return () => { clearTimeout(timer); off(); window.removeEventListener('focus', soon); };
}

export const shareDetail = (id: string) => api<ShareDetail>('GET', `/v1/shares/${id}`);
export const setAccess = (id: string, general: { feedback?: boolean; access: Access; linkRole: Role; orgId?: string | null }) =>
  api<ShareDetail>('PUT', `/v1/shares/${id}/access`, { access: general.access, linkRole: general.linkRole, ...(general.feedback !== undefined ? { feedback: general.feedback } : {}), ...(general.orgId ? { orgId: general.orgId } : {}) });
/** The whole people list; with `notify`, the newly added get an email with the link. */
export const setPeople = (rec: ShareRecord, people: Array<{ email: string; role: Role }>, notify?: { title: string; note?: string }) =>
  api<ShareDetail>('PUT', `/v1/shares/${rec.id}/people`, { people, ...(notify ? { notify: { link: shareLink(rec), title: notify.title.slice(0, 120), ...(notify.note ? { note: notify.note } : {}) } } : {}) });
export const suggest = (q: string) => api<{ people: Suggestion[]; orgs: Org[] }>('GET', `/v1/shares/suggest?q=${encodeURIComponent(q.slice(0, 100))}`);

/** Stops sharing: the link stops at once. Undo restores it (Nekko Cloud keeps it 30 days). */
export async function stopSharing(path: string): Promise<() => Promise<void>> {
  const rec = shareRecord(path);
  if (!rec) return async () => {};
  await oneAtATime(async () => { await api('DELETE', `/v1/shares/${rec.id}`); forgetShare(path); });
  return async () => { await api('POST', `/v1/shares/${rec.id}/restore`); remember(path, rec); };
}
