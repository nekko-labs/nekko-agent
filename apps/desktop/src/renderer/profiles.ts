import { useEffect, useState } from 'react';
import type { AppSettings, PendingInput, Profile, ProfileCopy, ProfilesState, SessionSummary, SessionsMoved } from '@nekko-agent/shared';
import { sessionLane } from '@nekko-agent/shared';
import { PROFILE_CATS } from './profileCats.js';
import { useStore } from './store.js';
import { tx } from './texts.js';

/**
 * Profiles (spec/platform/profiles.md, decision 0131): the list is read from
 * settings (`profiles`, `activeProfileId`) and changed only through the
 * daemon's `profiles:*` channels. A chat names its profile in `profileId`,
 * written once; only Move to profile (`sessions:move`) changes it. A chat with
 * no `profileId`, or one naming a deleted profile, belongs to the first profile.
 */

/** Profiles are on: the Experimental switch is set. */
export function profilesEnabled(settings: AppSettings | null | undefined): boolean {
  return settings?.experimental?.profiles === true;
}

/** The profiles, with the implicit first one when none was made yet. */
export function profilesOf(settings: AppSettings | null | undefined): Profile[] {
  const list = settings?.profiles?.filter((p) => p && typeof p.id === 'string') ?? [];
  return list.length > 0 ? list : [DEFAULT_PROFILE];
}

/** What everything a user had before profiles becomes: Personal. */
export const DEFAULT_PROFILE: Profile = { id: 'p_personal', name: 'Personal', color: 0, icon: { kind: 'cat', id: PROFILE_CATS[0].id }, createdAt: 0 };

export function activeProfile(settings: AppSettings | null | undefined): Profile {
  const list = profilesOf(settings);
  return list.find((p) => p.id === settings?.activeProfileId) ?? list[0];
}

/** The profile a chat belongs to. */
export function profileOfChat(profiles: readonly Profile[], profileId: string | undefined): Profile {
  return profiles.find((p) => p.id === profileId) ?? profiles[0];
}

/** A never-reused id, `p_` plus 12 hex characters. */
export function newProfileId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return `p_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The daemon owns the profile list (`profiles:*`, spec/platform/profiles.md):
 * run one change, then read the active profile's settings again, since a
 * switch changes every setting shown. A refusal becomes an error toast and `null`.
 */
export async function profileChange<T>(run: () => Promise<T>): Promise<T | null> {
  const { pushToast } = useStore.getState();
  let out: T;
  try {
    out = await run();
  } catch (e) {
    pushToast('error', (e as Error).message);
    return null;
  }
  await useStore.getState().refreshSettings(false);
  useStore.getState().applyTheme();
  return out;
}

/** Switch the active profile. */
export function switchProfile(id: string): Promise<ProfilesState | null> {
  if (useStore.getState().settings?.activeProfileId === id) return Promise.resolve(null);
  return profileChange(() => window.nekko.profilesSetActive(id));
}

/**
 * Save the editor's draft: a new profile (made active when `activate`), or a
 * rename and new look for an existing one. Answers the saved profile's id.
 */
export async function saveProfile(draft: Profile, isNew: boolean, opts: { copy?: ProfileCopy[]; activate?: boolean } = {}): Promise<string | null> {
  const name = draft.name.trim();
  if (!name) { useStore.getState().pushToast('error', tx('Give the profile a name.')); return null; }
  if (isNew) {
    const made = await profileChange(async () => {
      const made = await window.nekko.profilesCreate({ name, color: draft.color, icon: draft.icon }, { copy: opts.copy ?? [] });
      if (opts.activate) await window.nekko.profilesSetActive(made.profile.id);
      return made;
    });
    return made?.profile.id ?? null;
  }
  const before = profilesOf(useStore.getState().settings).find((p) => p.id === draft.id);
  const done = await profileChange(async () => {
    if (before?.name !== name) await window.nekko.profilesRename(draft.id, name);
    if (before?.color !== draft.color || JSON.stringify(before?.icon) !== JSON.stringify(draft.icon)) {
      await window.nekko.profilesRecolor(draft.id, { color: draft.color, icon: draft.icon });
    }
    return true;
  });
  return done ? draft.id : null;
}

/** Whether profiles have folders of their own yet, and which one cannot be deleted (`profiles:list`). */
export function useProfilesInfo(): ProfilesState | null {
  const settings = useStore((s) => s.settings);
  const [info, setInfo] = useState<ProfilesState | null>(null);
  const list = settings?.profiles;
  const active = settings?.activeProfileId;
  useEffect(() => {
    let live = true;
    window.nekko.profilesList?.().then((s) => { if (live) setInfo(s); }).catch(() => {}); // Older daemon: no answer, nothing isolated.
    return () => { live = false; };
  }, [list, active]);
  return info;
}

/** What a profile can and cannot lose, in words, for Delete profile's confirmation. */
export function deleteProfileWords(profile: Profile, profiles: readonly Profile[], chats: number, isolated: boolean): string {
  const home = profiles.find((p) => p.id !== profile.id)?.name ?? 'the first profile';
  if (!isolated) {
    if (chats === 0) return `Delete ${profile.name}? It has no chats.`;
    return `Delete ${profile.name}? ${chats === 1 ? 'Its chat moves' : `Its ${chats} chats move`} to ${home}.`;
  }
  const what = chats === 0 ? 'Its settings' : chats === 1 ? 'Its chat, settings' : `Its ${chats} chats, settings`;
  return `Delete ${profile.name}? ${what}, saved notes, skills, sign-ins, keys and connectors go with it, and its MCP servers stop. This cannot be undone.`;
}

/** The chats that belong to `profile`, given the full list. */
export function chatsOfProfile(sessions: readonly SessionSummary[], profiles: readonly Profile[], profile: Profile): SessionSummary[] {
  return sessions.filter((s) => profileOfChat(profiles, s.profileId).id === profile.id);
}

/** "1 needs you · 2 working", or "Idle", for a profile's top-level chats. */
export function profileStatusLine(chats: readonly SessionSummary[], running: ReadonlySet<string>, pending: Record<string, PendingInput>): { text: string; needsYou: number } {
  let needsYou = 0;
  let working = 0;
  for (const s of chats) {
    if (s.parentSessionId || s.archivedAt) continue;
    const { lane } = sessionLane({ running: running.has(s.id), pending: pending[s.id], stalled: s.stalled });
    if (lane === 'needs-you') needsYou++;
    else if (lane === 'working') working++;
  }
  const parts = [needsYou && `${needsYou} needs you`, working && `${working} working`].filter(Boolean);
  return { text: parts.length ? parts.join(' · ') : 'Idle', needsYou };
}

/** The side of an uploaded picture, in pixels. */
export const PROFILE_IMAGE_SIZE = 160;
/** A bigger file is refused before it is decoded. */
export const PROFILE_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

/** Where to cut the centred square from a `w` by `h` picture. */
export function centreSquare(w: number, h: number): { x: number; y: number; side: number } {
  const side = Math.min(w, h);
  return { x: Math.floor((w - side) / 2), y: Math.floor((h - side) / 2), side };
}

/**
 * An uploaded picture as a WebP data URL: the centred square, 160 px. Decoding
 * through the browser's own image loader means only formats it can draw get
 * through, and nothing but pixels survives the canvas.
 */
export async function squareImageDataUrl(file: Blob): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Choose a picture (PNG, JPEG, WebP or GIF).');
  if (file.size > PROFILE_IMAGE_MAX_BYTES) throw new Error('That picture is over 20 MB.');
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('That picture could not be read.'); });
  const { x, y, side } = centreSquare(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = PROFILE_IMAGE_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('That picture could not be read.');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, x, y, side, side, 0, 0, PROFILE_IMAGE_SIZE, PROFILE_IMAGE_SIZE);
  bitmap.close();
  // WebP keeps a photo near 10 KB, where PNG runs past 50 KB; it is all stored in settings for now.
  return canvas.toDataURL('image/webp', 0.9);
}

/**
 * Move to profile: the user's act only (no agent tool can do this). The daemon
 * takes each chat's sub-agents along, drops its folders and connector choices
 * (they are the old profile's), and moves its files to the other profile's
 * folder. With `undo`, a toast offers Undo, which moves them back with what
 * they dropped. Answers what moved, or `null` when the move was refused.
 */
export async function moveChatsToProfile(ids: readonly string[], profileId: string, opts: { undo?: boolean } = {}): Promise<SessionsMoved | null> {
  const { pushToast } = useStore.getState();
  let moved: SessionsMoved;
  try {
    moved = await window.nekko.moveSessions([...ids], profileId);
  } catch (e) {
    pushToast('error', (e as Error).message);
    return null;
  }
  await useStore.getState().refreshSessions();
  if (opts.undo && moved.moved.length > 0) {
    const name = profileOfChat(profilesOf(useStore.getState().settings), profileId).name;
    const top = moved.moved.filter((m) => ids.includes(m.id)).length;
    pushToast('info', top === 1
      ? tx('Moved the chat to {name}. Add its folders and connectors again there.', { name })
      : tx('Moved {n} chats to {name}. Add its folders and connectors again there.', { n: top, name }), {
      action: { label: tx('Undo'), run: () => void undoMove(moved) },
    });
  }
  return moved;
}

/** Undo a move: each chat back to the profile it left, with what it dropped. */
export async function undoMove(moved: SessionsMoved): Promise<void> {
  const byFrom = new Map<string, SessionsMoved['moved']>();
  for (const m of moved.moved) byFrom.set(m.from, [...(byFrom.get(m.from) ?? []), m]);
  try {
    for (const [from, chats] of byFrom) {
      await window.nekko.moveSessions(chats.map((c) => c.id), from, { restore: Object.fromEntries(chats.map((c) => [c.id, c.dropped])) });
    }
  } catch (e) {
    useStore.getState().pushToast('error', (e as Error).message);
  }
  await useStore.getState().refreshSessions();
}

/**
 * Continue in <profile>, from the row a refused tool call shows when it
 * reached another profile's folder (spec/platform/profiles.md, "When a model
 * reaches across"). The request forks: a new, empty chat in that profile with
 * the chat's last message waiting unsent in its composer. The chat stays where
 * it is, and nothing of its history, folders, attachments or connectors goes
 * across, so the user decides what the other profile sees. Answers the new chat.
 */
export async function continueInProfile(sessionId: string, profileId: string): Promise<string | null> {
  const store = useStore.getState();
  try {
    const source = await window.nekko.getSession(sessionId).catch(() => null);
    const last = [...(source?.messages ?? [])].reverse().find((m) => m.role === 'user');
    const text = last ? (last.skill ? last.skill.input : last.content) : '';
    const created = await window.nekko.createSession();
    // Made in the active profile; an empty chat has nothing to lose by the move, so no Undo.
    await window.nekko.moveSessions([created.id], profileId);
    await store.refreshSessions();
    if (text.trim()) store.seedComposer(created.id, text, []);
    store.showNewChat(created.id);
    return created.id;
  } catch (e) {
    store.pushToast('error', (e as Error).message);
    return null;
  }
}

/**
 * What a refused tool call tried, from the generic words the model read
 * ("Could not read `<path>`: ..."), for the row that names the profile.
 */
export function refusedAction(output: string): { verb: string; path: string } | null {
  const m = /^Could not (\w+) `([^`]+)`/.exec(output);
  return m ? { verb: m[1], path: m[2] } : null;
}
