import type { AppSettings, PendingInput, Profile, SessionSummary } from '@nekko-agent/shared';
import { sessionLane } from '@nekko-agent/shared';
import { PROFILE_CATS } from './profileCats.js';

/**
 * Profiles, slice 1 (spec/platform/profiles.md, decision 0131): the list lives in
 * settings, and a chat names its profile in `profileId`. A chat with no
 * `profileId`, or one naming a deleted profile, belongs to the first profile.
 * This organizes chats; it does not isolate them yet (#3739).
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
 * The settings patch that adds a profile. The first time, the implicit Personal
 * profile is written out too, so existing chats keep a named home.
 */
export function addProfilePatch(settings: AppSettings | null | undefined, profile: Profile): Partial<AppSettings> {
  return { profiles: [...profilesOf(settings), profile] };
}

export function updateProfilePatch(settings: AppSettings | null | undefined, id: string, change: Partial<Omit<Profile, 'id'>>): Partial<AppSettings> {
  return { profiles: profilesOf(settings).map((p) => (p.id === id ? { ...p, ...change } : p)) };
}

/**
 * Deleting a profile: its chats fall to the first remaining profile (they are
 * re-tagged by the caller), and the active one moves there if it was this one.
 * The last profile cannot be deleted.
 */
export function deleteProfilePatch(settings: AppSettings | null | undefined, id: string): Partial<AppSettings> | null {
  const list = profilesOf(settings);
  if (list.length <= 1 || !list.some((p) => p.id === id)) return null;
  const rest = list.filter((p) => p.id !== id);
  return { profiles: rest, ...(activeProfile(settings).id === id ? { activeProfileId: rest[0].id } : {}) };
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
 * Move to profile: the user's act only (no agent tool can do this). Sub-agents
 * go with their chat so a conversation never spans two profiles.
 */
export async function moveChatsToProfile(ids: readonly string[], profileId: string, sessions: readonly SessionSummary[] = []): Promise<void> {
  const all = new Set(ids);
  for (let grew = true; grew;) {
    grew = false;
    for (const s of sessions) if (s.parentSessionId && all.has(s.parentSessionId) && !all.has(s.id)) { all.add(s.id); grew = true; }
  }
  await Promise.all([...all].map((id) => window.nekko.setSessionOptions(id, { profileId }, { chatOnly: true })));
}
