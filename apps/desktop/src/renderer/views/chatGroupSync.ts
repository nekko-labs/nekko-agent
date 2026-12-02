import type { ChatGroupChange, ChatGroupDefinition } from '@nekko-agent/shared';
import { defaultChatGroupColor, type DefinedChatGroup } from './chatGroups.js';

export function syncDefinition(group: DefinedChatGroup): ChatGroupDefinition {
  return { ...group, color: group.color ?? defaultChatGroupColor(group.name ?? group.id) };
}

/** Only send IDs changed by this action; never replace the whole catalog from a view's snapshot. */
export function chatGroupChange(before: ReadonlyArray<DefinedChatGroup>, after: ReadonlyArray<DefinedChatGroup>): ChatGroupChange {
  const previous = new Map(before.map((group) => [group.id, syncDefinition(group)]));
  const next = new Set(after.map((group) => group.id));
  return {
    upsert: after.map(syncDefinition).filter((group) => {
      const old = previous.get(group.id);
      return !old || old.name !== group.name || old.color !== group.color;
    }),
    remove: before.filter((group) => !next.has(group.id)).map((group) => group.id),
  };
}
