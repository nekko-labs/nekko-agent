/**
 * Sharing a Library file with other people (#4485): read it, seal it
 * (shareCrypto.ts), send the sealed bytes to Nekko Cloud through the engine's
 * `cloud:api` proxy, and remember on this computer which share a path is, with
 * the key, so Copy link gives the same link every time. Nekko Cloud never
 * sees the key; the link carries it after `#`.
 */
import { digest, fromB64url, openSealed, sealFile, type SharedFile } from './shareCrypto.js';
import { lineEndingsLike, mergeText } from './textMerge.js';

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
export const oneAtATime = <T>(run: () => Promise<T>, name = 'nekko.shares'): Promise<T> =>
  (globalThis.navigator?.locks ? navigator.locks.request(name, run) as Promise<T> : run());

/**
 * Shares being edited together right now (#2751), and what to do when their file may have changed on
 * disk. The room saves for everyone, so the ordinary sending holds off, in every window of the app.
 */
const liveShares = new Map<string, Set<() => void>>();
export function holdForLive(id: string, fileMayHaveChanged: () => void): () => void {
  const all = liveShares.get(id) ?? new Set();
  liveShares.set(id, all.add(fileMayHaveChanged));
  return () => { all.delete(fileMayHaveChanged); if (!all.size) liveShares.delete(id); };
}
/** Whether this window has the share open live, which already shows who is there. */
export const liveHere = (id: string) => liveShares.has(id);
export const liveLock = (id: string) => `nekko.live.${id}`;
export async function isLive(id: string): Promise<boolean> {
  if (liveShares.has(id)) return true;
  const held = await globalThis.navigator?.locks?.query?.().catch(() => null);
  return !!held?.held?.some((l) => l.name === liveLock(id));
}
/** Which stored version this file last matched, and its digest: `text` as the share holds it. */
export async function noteStored(path: string, revision: number, text: string): Promise<void> {
  const rec = shareRecord(path);
  if (rec) remember(path, { ...rec, revision, digest: await digest(new TextEncoder().encode(text)), updatedAt: new Date().toISOString() });
}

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
/** The type a shared file is sealed with, from its name; empty for a kind that can't be shared. */
export const sharedType = (name: string) => TYPES[name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''] ?? '';
/** Whether a file with this name is text, so people it is shared with can change it here. Pictures are replaced whole, by their owner. */
export const isSharedText = (name: string) => {
  const type = sharedType(name);
  return !!type && (type === 'image/svg+xml' || !type.startsWith('image/'));
};
const nameOf = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

/** Why a file can't be shared, in words for the panel. */
export class ShareError extends Error {}

/** The file's bytes as Library can read them: text up to 1 MB, pictures up to 8 MB. */
export async function readForShare(path: string): Promise<SharedFile> {
  const name = nameOf(path);
  const type = sharedType(name);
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

/**
 * A shared file changed on disk because someone else's edit arrived (#4678). An open file pane
 * takes it in, over anything typed since: `read` is what was on disk and `written` what is now.
 */
export interface ShareArrival {
  path: string;
  read: string;
  written: string;
  /** Where the other version was kept whole, when both sides changed the same lines. */
  aside?: string;
}
const arrivals = new Set<(a: ShareArrival, here: boolean) => void>();
const windows = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('nekko.shares');
if (windows) windows.onmessage = (e: MessageEvent<ShareArrival>) => arrivals.forEach((f) => f(e.data, false));
/** Hears every arrival; `here` is false for one another window of the app brought in. */
export function onShareArrival(f: (a: ShareArrival, here: boolean) => void): () => void {
  arrivals.add(f);
  return () => { arrivals.delete(f); };
}
/** `quiet` tells open panes without announcing it. */
export function shareArrived(a: ShareArrival, quiet = false): void {
  arrivals.forEach((f) => f(a, !quiet));
  windows?.postMessage(a);
}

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

/** Seals `file` with a share's own key, so its link keeps working. */
export const sealAgain = (file: SharedFile, key: string) =>
  sealFile(file, { key: fromB64url(key), nonce: crypto.getRandomValues(new Uint8Array(12)) }).then((s) => s.blob);

/**
 * Brings the shared copy up to the file as it is now, as a new version with the
 * same link and key. Nothing is sent when the file has not changed. A version an
 * editor saved comes back to the file first (#4678); `latest` is the newest
 * version when the caller already knows it.
 */
export const refreshShare = (path: string, latest?: number) => oneAtATime(() => refresh(path, latest));
async function refresh(path: string, latest = 0): Promise<ShareRecord | null> {
  const rec = shareRecord(path);
  if (!rec) return null;
  if (await isLive(rec.id)) { liveShares.get(rec.id)?.forEach((look) => look()); return rec; }
  const file = await readForShare(path);
  const now = await digest(file.bytes);
  if (latest > rec.revision) return bringBack(path, rec, file, now);
  if (now === rec.digest) return rec;
  const blob = await sealAgain(file, rec.key);
  let revision = rec.revision;
  try {
    revision = (await api<{ revision: number }>('PUT', `/v1/shares/${rec.id}`, { blob, revision })).revision;
  } catch (e) {
    const current = await api<ShareDetail>('GET', `/v1/shares/${rec.id}`).catch(() => null);
    if (current?.deletedAt) { forgetShare(path); throw new ShareError('This file is no longer shared. Share it again for a new link.'); }
    if (!current || current.revision === revision) throw e;
    // Someone with Can edit saved a version since.
    return bringBack(path, rec, file, now);
  }
  const next = { ...rec, revision, digest: now, updatedAt: new Date().toISOString() };
  remember(path, next);
  return next;
}

/**
 * An editor's version comes back to the owner's file (#4678). An unchanged file takes it as it is.
 * One changed here too is merged with it; where both changed the same lines the file keeps its own,
 * and their whole version is saved beside it. What the merge made goes back up as the newest version.
 */
async function bringBack(path: string, rec: ShareRecord, file: SharedFile, now: string): Promise<ShareRecord> {
  const newest = await api<{ blob: string; revision: number }>('GET', `/v1/s/${rec.id}`);
  const theirs = await openSealed(newest.blob, rec.key);
  const keep = (over: Partial<ShareRecord>) => {
    const next = { ...rec, revision: newest.revision, updatedAt: new Date().toISOString(), ...over };
    remember(path, next);
    return next;
  };
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  if (!isSharedText(file.name)) {
    // The app can't write a picture into place. The version stays in Nekko Cloud, and this file goes on top once it changes.
    if (now === rec.digest) return keep({});
    const { revision } = await api<{ revision: number }>('PUT', `/v1/shares/${rec.id}`, { blob: await sealAgain(file, rec.key), revision: newest.revision });
    return keep({ revision, digest: now });
  }
  const mine = text(file.bytes);
  const other = lineEndingsLike(text(theirs.bytes), mine);
  if (other === mine) return keep({ digest: now });
  let merged = { text: other, conflict: false };
  if (now !== rec.digest) {
    // What both started from. Kept for 30 days; without it every difference counts as a conflict.
    const base = await api<{ blob: string }>('GET', `/v1/shares/${rec.id}/versions/${rec.revision}`)
      .then(async (v) => lineEndingsLike(text((await openSealed(v.blob, rec.key)).bytes), mine), () => null);
    merged = base === null ? { text: mine, conflict: true } : mergeText(base, mine, other);
  }
  // An agent or another app may have saved the file while the version was on its way: start over from that.
  const still = await readForShare(path);
  const stillNow = await digest(still.bytes);
  if (stillNow !== now) return bringBack(path, rec, still, stillNow);
  let aside: string | undefined;
  if (merged.conflict) {
    const at = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '');
    aside = path.replace(/(\.[^.\\/]+)?$/, (ext) => ` (shared edit ${at})${ext}`);
    await window.nekko.writeFile(aside, other);
  }
  if (merged.text !== mine) await window.nekko.writeFile(path, merged.text);
  const bytes = new TextEncoder().encode(merged.text);
  const settled = await digest(bytes);
  // No digest until the merge is up too, so a failure below is sent the next time.
  const next = keep({ digest: merged.text === other ? settled : '' });
  shareArrived({ path, read: mine, written: merged.text, ...(aside ? { aside } : {}) });
  if (merged.text === other) return next;
  const { revision } = await api<{ revision: number }>('PUT', `/v1/shares/${rec.id}`, { blob: await sealAgain({ ...file, bytes }, rec.key), revision: newest.revision });
  return keep({ revision, digest: settled });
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
    const latest = await newestVersions();
    for (const [path, rec] of Object.entries(records())) await refreshShare(path, latest.get(rec.id)).catch(() => {});
  }, wait);
}

/** The newest version of each share, in one small answer; empty when Nekko Cloud can't be asked. */
async function newestVersions(): Promise<Map<string, number>> {
  if (!Object.keys(records()).length) return new Map();
  const list = await api<{ shares?: Array<{ id: string; revision: number }> }>('GET', '/v1/shares').catch(() => null);
  return new Map((list?.shares ?? []).map((s) => [s.id, s.revision]));
}

/** Looks for editors' versions this often while the app is in view. */
const LOOK_EVERY_MS = 60_000;

/**
 * Keeps shared copies and their files in step: after each finished reply, when you come back from
 * another app, and once a minute while the app is in view for what an editor saved.
 */
export function startShareRefresh(): () => void {
  const soon = () => refreshSharesSoon();
  const off = window.nekko.onAgentEvent((e) => { if (e.type === 'done') soon(); });
  window.addEventListener('focus', soon);
  const look = setInterval(async () => {
    if (document.hidden) return;
    const latest = await newestVersions();
    for (const [path, rec] of Object.entries(records())) {
      const revision = latest.get(rec.id) ?? 0;
      if (revision > rec.revision) await refreshShare(path, revision).catch(() => {});
    }
  }, LOOK_EVERY_MS);
  return () => { clearTimeout(timer); clearInterval(look); off(); window.removeEventListener('focus', soon); };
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
