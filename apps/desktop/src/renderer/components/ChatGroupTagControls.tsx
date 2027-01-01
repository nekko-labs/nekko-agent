import React, { useMemo } from 'react';
import { useStore } from '../store.js';
import { ChatGroupTagPicker, type PickerCreate } from './ChatGroupTagPicker.js';
import { confirmDeletion } from './DeleteConfirmation.js';
import { assignChatGroupPlan, createChatGroup, deleteChatGroupPlan, type ChatGroup } from '../views/chatGroups.js';
import { addStoredChatTag, normalizeChatTags, toggleChatTag, chatTagKey } from '../views/chatTags.js';
import { chatGroupTagCatalog, useChatGroupPrefs } from '../views/useChatGroupPrefs.js';

type Patch = { chatGroup?: string | null; tags?: string[] };


/** Save patches on chats; one failure does not stop the rest. A toast names each failure, and the list refreshes. */
export async function saveChatPatches(entries: ReadonlyArray<[string, Patch]>): Promise<void> {
  const results = await Promise.allSettled(entries.map(async ([id, patch]) => {
    const saved = await window.nekko.setSessionOptions(id, patch);
    if (!saved) throw new Error('Chat no longer exists');
    // An open pane's header shows its own copy of the chat.
    window.dispatchEvent(new CustomEvent('nekko-session-brain', { detail: { id, session: saved } }));
  }));
  results.forEach((r, i) => { if (r.status === 'rejected') useStore.getState().pushToast('error', `${entries[i][0]}: ${String(r.reason)}`); });
  await useStore.getState().refreshSessions();
}

/** What the picker reads and does for some chats: their group and tags, the known ones, and the saves. */
export function useChatGroupTagActions(ids: ReadonlyArray<string>) {
  const sessions = useStore((s) => s.sessions);
  const prefs = useChatGroupPrefs();
  const catalog = useMemo(() => chatGroupTagCatalog(sessions, prefs.defined, prefs.storedTags), [sessions, prefs.defined, prefs.storedTags]);
  const chats = ids.map((id) => {
    const s = sessions.find((x) => x.id === id);
    return { id, chatGroup: s?.chatGroup, tags: s?.tags };
  });
  const apply = (entries: Array<[string, Patch]>) => {
    if (entries.length > 0) void saveChatPatches(entries);
  };
  const pickGroup = (group: ChatGroup | null) => {
    const plan = assignChatGroupPlan(prefs.defined, group);
    if (plan.defined.length !== prefs.defined.length) prefs.updateDefined(plan.defined);
    apply(ids.map((id): [string, Patch] => [id, { chatGroup: plan.value }]));
  };
  const toggleTag = (tag: string) => {
    const next = toggleChatTag(chats, tag);
    apply(ids.flatMap((id, i): Array<[string, Patch]> => (next[i] ? [[id, { tags: next[i]! }]] : [])));
  };
  const create = (input: PickerCreate) => {
    if (input.kind === 'group') {
      const made = createChatGroup(prefs.defined, { name: input.name, color: input.color });
      if (!made) return;
      prefs.updateDefined(made.defined);
      apply(ids.map((id): [string, Patch] => [id, { chatGroup: made.entry.id }]));
    } else {
      prefs.updateStoredTags(addStoredChatTag(prefs.storedTags, input.name));
      apply(ids.flatMap((id, i): Array<[string, Patch]> => {
        const has = normalizeChatTags(chats[i].tags).some((t) => chatTagKey(t) === chatTagKey(input.name));
        return has ? [] : [[id, { tags: normalizeChatTags([...(chats[i].tags ?? []), input.name]) }]];
      }));
    }
  };
  /** Delete a group everywhere; its chats (archived too) stay, out of any group. Asks first when chats are in it. */
  const deleteGroup = async (group: ChatGroup) => {
    const plan = deleteChatGroupPlan(prefs.defined, sessions, group);
    const n = plan.ids.length;
    if (n > 0 && !await confirmDeletion(`Delete the group "${group.name ?? 'Untitled group'}"? Its ${n} chat${n === 1 ? '' : 's'} stay where they are.`)) return;
    prefs.updateDefined(plan.defined);
    if (n > 0) void saveChatPatches(plan.ids.map((id): [string, Patch] => [id, { chatGroup: null }]));
  };
  /** Delete a tag everywhere: off the saved list and every chat carrying it. Asks first when chats carry it. */
  const deleteTag = async (tag: string) => {
    const key = chatTagKey(tag);
    const carrying = sessions.filter((s) => (s.tags ?? []).some((t) => chatTagKey(t) === key));
    const n = carrying.length;
    if (n > 0 && !await confirmDeletion(`Delete the tag "#${tag}"? It comes off ${n} chat${n === 1 ? '' : 's'}.`)) return;
    prefs.updateStoredTags(prefs.storedTags.filter((t) => chatTagKey(t) !== key));
    if (n > 0) void saveChatPatches(carrying.map((s): [string, Patch] => [s.id, { tags: normalizeChatTags(s.tags).filter((t) => chatTagKey(t) !== key) }]));
  };
  return { chats, catalog, pickGroup, toggleTag, create, deleteGroup, deleteTag };
}

/** The picker for these chats, wired to the saves. Picking a group, toggling a tag or creating keeps it open; clicking outside or Escape closes it. */
export function ChatGroupTagPickerFor({ ids, onClose }: { ids: ReadonlyArray<string>; onClose: () => void }) {
  const { chats, catalog, pickGroup, toggleTag, create, deleteGroup, deleteTag } = useChatGroupTagActions(ids);
  return (
    <ChatGroupTagPicker
      groups={catalog.groups}
      tags={catalog.tags}
      chats={chats}
      resolve={catalog.index.resolve}
      onPickGroup={pickGroup}
      onToggleTag={toggleTag}
      onCreate={create}
      onDeleteGroup={(g) => void deleteGroup(g)}
      onDeleteTag={(t) => void deleteTag(t)}
      onClose={onClose}
    />
  );
}
