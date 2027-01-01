import React, { useRef, useState } from 'react';
import type { ChatTab } from '../chatTabs.js';
import { StatusIcon } from './WorkspaceCard.js';
import { GfCloseIcon } from '../gentleface-icons.js';
import { PlusIcon } from '../icons.js';

/*
 * Open chats as tabs across the top of the Agents page (#4957). A tab is a
 * chat window of the wall: the status glyph, the title, and × to close it (the
 * chat stays in the Agents panel). + starts a chat, a drag reorders, and
 * ⌘1 to ⌘9 pick one. Selected is the label in --ink on a wash, as in every
 * tab strip here; the status glyph is the only colour.
 */

const DRAG_TYPE = 'application/x-nekko-chat-tab';

export const ChatTabs = React.memo(function ChatTabs({ tabs, activeId, onSelect, onClose, onNew, onMove }: {
  tabs: ChatTab[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onNew: () => void;
  onMove: (from: string, to: string) => void;
}) {
  const dragging = useRef<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  return (
    <div className="chat-tabs" role="tablist" aria-label="Open chats" data-chat-tabs>
      {tabs.map((tab, i) => {
        const on = tab.id === activeId;
        return (
          <div
            key={tab.id}
            className="chat-tab"
            role="presentation"
            data-chat-tab={tab.id}
            data-over={over === tab.id && dragging.current !== tab.id ? '' : undefined}
            draggable
            onDragStart={(e) => {
              dragging.current = tab.id;
              e.dataTransfer?.setData(DRAG_TYPE, tab.id);
              if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(e) => {
              if (!dragging.current) return;
              e.preventDefault();
              if (over !== tab.id) setOver(tab.id);
            }}
            onDragLeave={() => setOver((o) => (o === tab.id ? null : o))}
            onDrop={(e) => {
              e.preventDefault();
              const from = dragging.current;
              dragging.current = null;
              setOver(null);
              if (from && from !== tab.id) onMove(from, tab.id);
            }}
            onDragEnd={() => { dragging.current = null; setOver(null); }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={on}
              className="chat-tab__label"
              title={i < 9 ? `${tab.title} (⌘${i + 1})` : tab.title}
              onClick={() => onSelect(tab.id)}
            >
              <StatusIcon circleDone status={tab.status} />
              <span className="chat-tab__title">{tab.title}</span>
            </button>
            <button type="button" className="chat-tab__close" aria-label={`Close ${tab.title}`} onClick={() => onClose(tab.id)}>
              <GfCloseIcon className="h-3 w-3" />
            </button>
          </div>
        );
      })}
      <button type="button" className="chat-tabs__new" aria-label="New chat" title="New chat" onClick={onNew}>
        <PlusIcon className="h-3.5 w-3.5" />
      </button>
    </div>
  );
});
