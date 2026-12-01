import React, { useRef, useState } from 'react';
import { useStore } from '../store.js';
import { FolderIcon } from '../icons.js';

/**
 * A zone just freed by archiving its chat (#2187): a message box for the next
 * chat, in the archived chat's folders. Nothing is created until the first
 * character is typed; then `onStart` makes the chat and the zone becomes its
 * window, carrying over whatever has been typed by then. It never takes focus
 * by itself, so archiving several chats in a row moves nothing.
 */
export function WallZoneNewChat({ workspaceIds, onStart }: {
  workspaceIds: string[];
  /** Make the chat with this text as its draft; `latest` reads what was typed while it was being made. */
  onStart: (latest: () => string) => Promise<void>;
}) {
  const saved = useStore((s) => s.settings?.workspaces);
  const folder = workspaceIds.map((id) => saved?.find((w) => w.id === id)).find(Boolean);
  const box = useRef<HTMLTextAreaElement>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = () => {
    if (starting || !box.current?.value.trim()) return;
    setStarting(true);
    setError(null);
    onStart(() => box.current?.value ?? '').catch((e) => {
      setStarting(false);
      setError(`Couldn't start the chat: ${e instanceof Error ? e.message : String(e)}`);
    });
  };
  return (
    <div className="wall-zone-new-chat" data-zone-new-chat>
      <textarea
        ref={box}
        className="wall-zone-new-chat__box"
        rows={3}
        aria-label="Message a new agent in this zone"
        placeholder="What's next? Type to start a new chat here"
        onInput={start}
        aria-busy={starting || undefined}
      />
      {folder && <span className="wall-zone-new-chat__where" title={folder.path}><FolderIcon className="h-3 w-3 shrink-0" /><span className="truncate">{folder.name}</span></span>}
      {error && <p role="alert" className="text-danger-text">{error}</p>}
    </div>
  );
}
