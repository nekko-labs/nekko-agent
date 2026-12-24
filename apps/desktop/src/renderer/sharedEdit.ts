/**
 * Changing a file someone shared with you, when you may edit it (#4678). What you type is kept in the
 * copy on this computer first, then sealed here and sent to Nekko Cloud as the share's next version.
 * If someone saved in between, the two are merged by line; when both changed the same lines nothing is
 * sent until you pick a version. The copy's manifest says which version it came from (`revision`) and
 * what Nekko Cloud has (`sent`), so an edit made offline or cut short goes out later.
 */
import type { SharedCopy, SharedCopyMeta } from '@nekko-agent/shared';
import { artifactKind } from './artifactsIndex.js';
import { digest, openSealed } from './shareCrypto.js';
import { isLive, isSharedText, oneAtATime, sealAgain, shareArrived, sharedType } from './shareService.js';
import { appDeps, copyMeta, problemOf, refreshSharedCopy, type CopyCheck, type Sealed } from './sharedLinkOpen.js';
import { lineEndingsLike, mergeText } from './textMerge.js';

/** Text you were given Can edit on. A design changes by a new version beside it, so it stays view-only here. */
export const canEditCopy = (c: Pick<SharedCopy, 'name' | 'role'>) => c.role === 'editor' && isSharedText(c.name) && artifactKind(c.name) !== 'design';

const find = async (id: string) => (await window.nekko.listSharedCopies?.())?.find((c) => c.id === id) ?? null;
const textOf = async (c: SharedCopy) => (await window.nekko.readFile(c.path)).content;
const bytesOf = (text: string) => new TextEncoder().encode(text);
const plain = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const words = (e: unknown) => (e instanceof Error ? e.message : String(e));
const fetchSealed = (id: string) => window.nekko.cloudApi('GET', `/v1/s/${id}`) as Promise<Sealed>;

/** Reading and writing one copy with its manifest, one at a time across windows. Never held during a request. */
const onDisk = <T>(run: () => Promise<T>): Promise<T> => oneAtATime(run, 'nekko.shared-copies');
/** Changes what is kept beside the copy, leaving whatever text it holds now. */
const note = (id: string, over: Partial<SharedCopyMeta>) => onDisk(async () => {
  const c = await find(id);
  if (c) await window.nekko.saveSharedCopy!(id, c.name, bytesOf(await textOf(c)), { key: c.key, revision: c.revision, role: c.role, sent: c.sent, ...over });
});

/** Keeps what you typed on this computer. It is sent by `syncSharedEdit`. */
export const keepSharedEdit = (id: string, text: string) => onDisk(async () => {
  const c = await find(id);
  if (!c) throw new Error('This copy was removed from Library.');
  await window.nekko.saveSharedCopy!(id, c.name, bytesOf(lineEndingsLike(text, await textOf(c))), { key: c.key, revision: c.revision, role: c.role, sent: c.sent });
});

/** Which stored version this copy last matched, for an edit made together with others. */
export const noteCopyStored = async (id: string, revision: number, text: string) => note(id, { revision, sent: await digest(bytesOf(text)) });

const isUnsent = async (c: SharedCopy, text: string) => !!c.sent && await digest(bytesOf(text)) !== c.sent;

/**
 * Sends an unsent edit, or looks for a newer version when there is none. `choose` settles a conflict:
 * keep `mine` as the newest version, or take `theirs`.
 */
export const syncSharedEdit = (id: string, choose?: 'mine' | 'theirs'): Promise<CopyCheck> => oneAtATime(() => sync(id, choose));

async function sync(id: string, choose?: 'mine' | 'theirs', tries = 3): Promise<CopyCheck> {
  const copy = await find(id);
  if (!copy) return { state: 'gone' };
  if (await isLive(id)) return { state: 'current' };
  const mine = await textOf(copy);
  if (!await isUnsent(copy, mine)) {
    // An editor may ask which version is newest without fetching the file; anything unexpected takes the full look.
    if (canEditCopy(copy)) {
      const now = await (window.nekko.cloudApi('GET', `/v1/shares/${id}/versions`) as Promise<{ current?: { revision: number } }>).catch(() => null);
      if (now?.current?.revision === copy.revision) return { state: 'current' };
    }
    const found = await refreshSharedCopy(copy, appDeps(() => {}, 0));
    if (found.state === 'updated') shareArrived({ path: copy.path, read: mine, written: await textOf({ ...copy, path: found.path }) }, true);
    return found;
  }
  const send = async (text: string, revision: number) => {
    const blob = await sealAgain({ name: copy.name, type: sharedType(copy.name), bytes: bytesOf(text) }, copy.key);
    const made = await window.nekko.cloudApi('PUT', `/v1/shares/${id}`, { blob, revision }) as { revision: number };
    await note(id, { revision: made.revision, sent: await digest(bytesOf(text)) });
  };

  if (!choose && copy.role === 'editor') {
    try { await send(mine, copy.revision); return { state: 'saved' }; } catch (e) {
      // Only a newer version or a changed role is worth a second look; the rest waits for the next try.
      if (!/conflict|not-found|no-longer-shared/.test(words(e))) return { state: 'unchecked', problem: problemOf(words(e)) };
    }
  }
  try {
    const newest = await fetchSealed(id);
    if (newest.role !== 'editor' && choose !== 'theirs') { await note(id, { role: 'viewer' }); return { state: 'refused' }; }
    const theirs = await openSealed(newest.blob, copy.key).catch(() => null);
    if (!theirs) return { state: 'unchecked', problem: 'damaged' };
    const other = lineEndingsLike(plain(theirs.bytes), mine);
    if (!choose && newest.revision === copy.revision) {
      if (copy.role === 'editor') return { state: 'unchecked', problem: 'unavailable' };
      // Can edit was given back.
      await note(id, { role: 'editor' });
      await send(mine, copy.revision);
      return { state: 'saved' };
    }
    if (choose === 'mine') { await send(mine, newest.revision ?? copy.revision); return { state: 'saved' }; }

    let text = choose === 'theirs' ? plain(theirs.bytes) : null;
    if (text === null) {
      const base = await (window.nekko.cloudApi('GET', `/v1/shares/${id}/versions/${copy.revision}`) as Promise<Sealed>)
        .then(async (v) => lineEndingsLike(plain((await openSealed(v.blob, copy.key)).bytes), mine), () => null);
      const merged = base === null ? { text: mine, conflict: other !== mine } : mergeText(base, mine, other);
      if (merged.conflict) return { state: 'conflict' };
      text = merged.text;
    }
    const meta = await copyMeta(copy.key, newest, theirs.bytes);
    const typing = await onDisk(async () => {
      const now = await find(id);
      if (!now || await textOf(now) !== mine) return true;
      await window.nekko.saveSharedCopy!(id, now.name, bytesOf(text), meta);
      return false;
    });
    // Typed since: start over from what is there now.
    if (typing) return tries > 0 ? await sync(id, choose, tries - 1) : { state: 'unchecked', problem: 'unavailable' };
    shareArrived({ path: copy.path, read: mine, written: text }, true);
    if (choose === 'theirs' || text === other) return choose === 'theirs' ? { state: 'current' } : { state: 'saved' };
    await send(text, newest.revision ?? copy.revision);
    return { state: 'saved' };
  } catch (e) {
    const problem = problemOf(words(e));
    if (problem === 'gone') return { state: 'gone' };
    // Someone saved again while this merged: the next try merges with that.
    if (/conflict/.test(words(e)) && tries > 0) return sync(id, choose, tries - 1);
    return { state: 'unchecked', problem };
  }
}

const listeners = new Set<(id: string, result: CopyCheck) => void>();
/** Hears how each edit's sending went, for the open file's header. */
export function onSharedEditSent(f: (id: string, result: CopyCheck) => void): () => void {
  listeners.add(f);
  return () => { listeners.delete(f); };
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** Sends once typing has paused for `wait` ms: each version sent is kept for 30 days, so not one per pause. */
export function sendSharedEditSoon(id: string, wait: number): void {
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(() => {
    timers.delete(id);
    void syncSharedEdit(id).then((result) => listeners.forEach((f) => f(id, result))).catch(() => {});
  }, wait));
}

/** Sends every edit an earlier run could not: made offline, or cut short by quitting. */
export async function sendUnsentEdits(): Promise<void> {
  for (const c of await window.nekko.listSharedCopies?.().catch(() => []) ?? []) {
    if (canEditCopy(c) && !timers.has(c.id) && await isUnsent(c, await textOf(c)).catch(() => false)) sendSharedEditSoon(c.id, 0);
  }
}
