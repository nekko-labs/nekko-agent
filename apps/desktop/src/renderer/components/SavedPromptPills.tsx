import React from 'react';
import type { PromptTemplate, Session } from '@nekko-agent/shared';
import { PillList } from './PillList.js';
import { useStore } from '../store.js';
import { pickInList } from '../pickQueue.js';

/**
 * The saved prompts a chat adds to its system prompt, as removable pills above
 * the composer (the same `PillList` as the skills, with the +N counter past
 * three). The × saves the shorter list on the chat; an id whose prompt was
 * deleted shows as "Removed prompt" so it can still be taken off.
 */
export function SavedPromptPills({ sessionId, ids, prompts, onSaved }: {
  sessionId: string;
  ids: readonly string[];
  prompts: readonly PromptTemplate[];
  onSaved: (session: Session) => void;
}) {
  if (!ids.length) return null;
  return (
    <div className="flex shrink-0 items-center gap-2 px-5 pt-2" data-composer-prompts>
      <PillList
        noun="prompt"
        items={ids.map((id) => {
          const p = prompts.find((x) => x.id === id);
          return { id, label: p?.name ?? 'Removed prompt', title: p?.body };
        })}
        onRemove={(id) => {
          // The same per-chat queue as the Mode panel's picks, so a x never races one.
          void pickInList(sessionId, 'savedPromptIds', ids, id, false, async (patch) => {
            const updated = await window.nekko.setSessionOptions(sessionId, patch);
            if (updated) onSaved(updated);
            return updated;
          }).catch((e) => useStore.getState().pushToast('error', String(e)));
        }}
      />
      <span className="truncate text-2xs text-ink-faint">Saved prompt · in the system prompt, shown in context →</span>
    </div>
  );
}
