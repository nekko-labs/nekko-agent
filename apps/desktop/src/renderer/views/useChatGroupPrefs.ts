import { useCallback, useEffect, useState } from 'react';
import { useStore } from '../store.js';
import { CHAT_GROUP_PREFS_EVENT, buildChatGroupIndex, readDefinedChatGroups, saveDefinedChatGroups, type DefinedChatGroup } from './chatGroups.js';
import { chatGroupChange, syncDefinition } from './chatGroupSync.js';
import { knownChatTags, readStoredChatTags, saveStoredChatTags } from './chatTags.js';

const IMPORTED = 'nekko.chatGroupsImported';
let queue = Promise.resolve();
let readPending = false;
let sharedGroups: DefinedChatGroup[] | undefined;
const listeners = new Set<(next: DefinedChatGroup[]) => void>();

function publish(groups: DefinedChatGroup[]) {
  if (!Array.isArray(groups)) throw new Error('Invalid chat group catalog');
  sharedGroups = groups;
  listeners.forEach((listener) => listener(groups));
}

function run(job: () => Promise<void>) {
  const result = queue.then(job);
  queue = result.catch(() => {});
  return result;
}

function readLegacyGroups() {
  try {
    if (localStorage.getItem(IMPORTED)) return [];
  } catch { /* local storage may be unavailable */ }
  return readDefinedChatGroups();
}

async function readCatalog() {
  const legacy = readLegacyGroups();
  if (legacy.length) {
    const groups = await window.nekko.chatGroupsChange({ import: legacy.map(syncDefinition) });
    publish(groups);
    // Set only after the daemon acknowledged the import. Never copy remote definitions to this key.
    try { localStorage.setItem(IMPORTED, '1'); } catch { /* importing again is safe */ }
  } else {
    publish(await window.nekko.chatGroupsList());
  }
}

function refresh() {
  if (!window.nekko?.chatGroupsList || readPending) return;
  readPending = true;
  void run(async () => {
    readPending = false;
    await readCatalog();
  }).catch(() => { /* keep the previous catalog until the engine reconnects */ });
}

/** The group catalog is shared through the daemon; tags remain a window preference. */
export function useChatGroupPrefs() {
  const [defined, setDefined] = useState<DefinedChatGroup[]>(() => sharedGroups ?? readLegacyGroups());
  const [storedTags, setStoredTags] = useState<string[]>(readStoredChatTags);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const reread = () => {
      if (!window.nekko?.chatGroupsList) setDefined(readDefinedChatGroups());
      setStoredTags(readStoredChatTags());
    };
    listeners.add(setDefined);
    if (sharedGroups) setDefined(sharedGroups);
    refresh();
    const off = window.nekko?.onCloudStatus?.(refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener(CHAT_GROUP_PREFS_EVENT, reread);
    window.addEventListener('storage', reread);
    return () => {
      listeners.delete(setDefined);
      off?.();
      window.removeEventListener('focus', refresh);
      window.removeEventListener(CHAT_GROUP_PREFS_EVENT, reread);
      window.removeEventListener('storage', reread);
    };
  }, []);
  const updateDefined = useCallback((next: DefinedChatGroup[]) => {
    if (!window.nekko?.chatGroupsChange) {
      setDefined(next);
      saveDefinedChatGroups(next);
      return;
    }
    const change = chatGroupChange(defined, next);
    if (!change.upsert?.length && !change.remove?.length) return;
    void run(async () => {
      publish(await window.nekko.chatGroupsChange(change));
    }).catch((err) => useStore.getState().pushToast('error', String(err)));
  }, [defined]);
  const updateStoredTags = useCallback((next: string[]) => { setStoredTags(next); saveStoredChatTags(next); }, []);
  return { defined, updateDefined, storedTags, updateStoredTags };
}

/** The groups and tags the picker offers: the saved lists plus what every chat carries. */
export function chatGroupTagCatalog(sessions: ReadonlyArray<{ chatGroup?: string | null; tags?: string[] | null }>, defined: ReadonlyArray<DefinedChatGroup>, storedTags: ReadonlyArray<string>) {
  const index = buildChatGroupIndex(sessions, defined);
  return { index, groups: index.groups, tags: knownChatTags(sessions, storedTags) };
}
