import { createContext, useContext, useSyncExternalStore } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { AppSettings } from '@nekko-agent/shared';
import { activeProfile, profileOfChat, profilesEnabled, profilesOf } from './profiles.js';
import { useStore } from './store.js';

/**
 * A chat reads its own profile's settings (spec/platform/profiles.md, "The
 * wall mixes profiles"): on a wall that mixes profiles, a Work chat's folders,
 * connectors and default permission mode are Work's, whatever profile is
 * active. The store holds the active profile's settings; another profile's
 * come from `settings:get({ profileId })` and are kept here, read again
 * whenever the active profile's change (a switch or an edit).
 *
 * `ChatProfileContext` carries the chat's profile when it is not the active
 * one (null otherwise), so the controls inside a chat pane read through
 * [`useChatSettings`] without being handed the chat.
 */
export const ChatProfileContext = createContext<string | null>(null);

const cache = new Map<string, AppSettings>();
const loading = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

function changed() {
  version += 1;
  for (const l of listeners) l();
}

function load(profileId: string) {
  if (loading.has(profileId)) return;
  loading.add(profileId);
  window.nekko.getSettings({ profileId })
    .then((s) => { cache.set(profileId, s); changed(); })
    // A profile deleted meanwhile, or an older daemon: the chat reads nothing.
    .catch(() => { if (cache.delete(profileId)) changed(); })
    .finally(() => loading.delete(profileId));
}

let following = false;
function follow() {
  if (following) return;
  following = true;
  useStore.subscribe((s, prev) => {
    if (s.settings !== prev.settings) for (const id of cache.keys()) load(id);
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The settings of profile `profileId` (null: the active one's, from the store), through `select`. */
export function useProfileSettings<T>(profileId: string | null, select: (s: AppSettings | null) => T): T {
  const own = useStore(useShallow((s) => select(profileId ? null : s.settings)));
  useSyncExternalStore(subscribe, () => version, () => version);
  if (!profileId) return own;
  follow();
  const other = cache.get(profileId);
  if (!other) load(profileId);
  return select(other ?? null);
}

/** The settings of the chat whose pane this is, through `select` (the active profile's outside a chat). */
export function useChatSettings<T>(select: (s: AppSettings | null) => T): T {
  return useProfileSettings(useContext(ChatProfileContext), select);
}

/** The chat's profile when profiles are on and it is not the active one, else null. */
export function useOtherProfileOf(sessionId: string | undefined): string | null {
  const profileId = useStore((s) => s.sessions.find((x) => x.id === sessionId)?.profileId);
  return useStore((s) => {
    if (!sessionId || !profilesEnabled(s.settings)) return null;
    const id = profileOfChat(profilesOf(s.settings), profileId).id;
    return id === activeProfile(s.settings).id ? null : id;
  });
}

/** Forget what was read (tests). */
export function resetChatProfileSettings() {
  cache.clear();
  loading.clear();
  changed();
}
