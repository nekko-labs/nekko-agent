/**
 * Opening a share link in the app (#4720): `nekko-agent://library/shared?id=<id>&k=<key>`, which
 * the link's page (nekkoagent.com/s/<id>) hands over when someone picks Open in Nekko Agent.
 *
 * If this computer shared the file, its own file opens. Otherwise the sealed bytes come from
 * Nekko Cloud as the signed-in account (so a share for certain people works), or with no account
 * when this computer is signed out (#4727, a link share needs none), are unlocked here
 * with the key from the link, kept as a copy in the app's data (main/sharedFiles.ts), and opened
 * in Library. Library shows a loader card while that happens (SharedFileLoader).
 */
import { digest, openSealed, type SharedFile } from './shareCrypto.js';
import { pathForShare } from './shareService.js';
import type { SharedCopy, SharedCopyMeta } from '@nekko-agent/shared';

export type SharedStage = 'download' | 'unlock' | 'open';
/** Why a shared file did not open, in the loader's words. */
export type SharedProblem = 'guest' | 'sign-in' | 'denied' | 'gone' | 'damaged' | 'unavailable' | 'desktop-only';

export interface SharedOpening {
  id: string;
  key: string;
  /** The file's name once it is unlocked. */
  name: string | null;
  stage: SharedStage;
  problem: SharedProblem | null;
  /** Nekko Cloud's own words, for a problem that has none of ours. */
  detail?: string;
  /** This computer shared it: its own file opens. */
  own?: boolean;
  /** Set as the card fades out over the opened file. */
  closing?: boolean;
}

export class SharedLinkError extends Error {
  constructor(readonly problem: SharedProblem, message: string = problem) { super(message); }
}

/** What Nekko Cloud's answer (as the engine words it) means for the person opening the link. */
export function problemOf(message: string): SharedProblem {
  if (message.includes('guest-verification-required')) return 'guest';
  if (/sign in|signed out|unauthenticated/i.test(message)) return 'sign-in';
  if (/no-access/.test(message)) return 'denied';
  if (/no-longer-shared|not-found/.test(message)) return 'gone';
  return 'unavailable';
}

/** What Nekko Cloud answers for `GET /v1/s/<id>`: the sealed bytes and which version they are. */
export interface Sealed { blob: string; revision?: number; role?: 'viewer' | 'editor' }
/** What is kept beside a copy made from `sealed`. */
export const copyMeta = async (key: string, sealed: Sealed, bytes: Uint8Array): Promise<SharedCopyMeta> =>
  ({ key, revision: sealed.revision ?? 0, role: sealed.role === 'editor' ? 'editor' : 'viewer', sent: await digest(bytes) });

export interface OpenSharedDeps {
  /** This computer's own file, when it is the one that shared it. */
  owned(id: string): string | null;
  /** The sealed file from Nekko Cloud. */
  fetchSealed(id: string): Promise<Sealed>;
  redeem?(id: string, ticket: string): Promise<Sealed>;
  unlock(blob: string, key: string): Promise<SharedFile>;
  /** Keeps the unlocked copy and answers its path; missing outside the desktop app. */
  keep?: (id: string, name: string, bytes: Uint8Array, meta: SharedCopyMeta) => Promise<string>;
  step(stage: SharedStage, name?: string, own?: boolean): Promise<void> | void;
}

/** The path to open for a share link. Throws a SharedLinkError that says why it can't. */
export async function openShared(link: { id: string; key: string; ticket?: string }, deps: OpenSharedDeps): Promise<string> {
  const own = deps.owned(link.id);
  if (own) {
    await deps.step('open', own.split(/[\\/]/).pop(), true);
    return own;
  }
  if (!deps.keep) throw new SharedLinkError('desktop-only');
  await deps.step('download');
  let sealed: Sealed;
  try {
    // A failed/expired handoff falls back to normal account access or verification.
    sealed = link.ticket && deps.redeem
      ? await deps.redeem(link.id, link.ticket).catch(() => deps.fetchSealed(link.id))
      : await deps.fetchSealed(link.id);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw new SharedLinkError(problemOf(message), message);
  }
  await deps.step('unlock');
  let file: SharedFile;
  // AES-GCM refuses a changed byte or the wrong key, so a file that opens is the one that was shared.
  try { file = await deps.unlock(sealed.blob, link.key); } catch { throw new SharedLinkError('damaged'); }
  await deps.step('open', file.name);
  return deps.keep(link.id, file.name, file.bytes, await copyMeta(link.key, sealed, file.bytes));
}

/** Each stage shows at least this long, so the card reads instead of flashing. */
export const STAGE_MS = 300;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The app's own dependencies for openShared. */
export function appDeps(onStep: (stage: SharedStage, name?: string, own?: boolean) => void, pace = STAGE_MS): OpenSharedDeps {
  return {
    owned: pathForShare,
    fetchSealed: (id) => window.nekko.cloudApi('GET', `/v1/s/${id}`) as Promise<Sealed>,
    redeem: (id, ticket) => window.nekko.cloudApi('POST', `/v1/s/${id}/redeem`, { ticket }) as Promise<Sealed>,
    unlock: openSealed,
    keep: window.nekko.saveSharedCopy ? (id, name, bytes, meta) => window.nekko.saveSharedCopy!(id, name, bytes, meta) : undefined,
    step: async (stage, name, own) => { onStep(stage, name, own); await wait(pace); },
  };
}

/**
 * What checking a kept copy against Nekko Cloud found (#4728): it is the newest, a newer version
 * replaced it, the share was stopped (the copy stays), or Nekko Cloud could not be asked.
 */
export type CopyCheck =
  | { state: 'current' }
  /** Someone with Can edit (#4678): an edit here is on its way. */
  | { state: 'sending' }
  /** Someone with Can edit: what they changed here is the newest version now. */
  | { state: 'saved' }
  /** Another editor changed the same lines: whoever is here picks which version stays. */
  | { state: 'conflict' }
  /** Can edit was taken away while changes here were unsent; they stay on this computer. */
  | { state: 'refused' }
  | { state: 'updated'; path: string; revision: number }
  | { state: 'gone' }
  | { state: 'unchecked'; problem: SharedProblem };

/** Fetches the share again and keeps the newer version when there is one. Never throws. */
export async function refreshSharedCopy(copy: Pick<SharedCopy, 'id' | 'key' | 'revision' | 'role'>, deps: Pick<OpenSharedDeps, 'fetchSealed' | 'unlock' | 'keep'>): Promise<CopyCheck> {
  let sealed: Sealed;
  try {
    sealed = await deps.fetchSealed(copy.id);
  } catch (e) {
    const problem = problemOf(e instanceof Error ? e.message : String(e));
    return problem === 'gone' ? { state: 'gone' } : { state: 'unchecked', problem };
  }
  const revision = sealed.revision ?? 0;
  if (!deps.keep || (revision <= copy.revision && (copy.role ?? 'viewer') === (sealed.role ?? 'viewer'))) return { state: 'current' };
  try {
    const file = await deps.unlock(sealed.blob, copy.key);
    const path = await deps.keep(copy.id, file.name, file.bytes, await copyMeta(copy.key, sealed, file.bytes));
    return revision > copy.revision ? { state: 'updated', path, revision } : { state: 'current' };
  } catch {
    return { state: 'unchecked', problem: 'damaged' };
  }
}
