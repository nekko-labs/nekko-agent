import React from 'react';
import { CloseIcon } from '../icons.js';
import { NekkoAvatar } from './Mascot.js';
import { tx } from '../texts.js';

/*
 * The first chat's moment, in the chat itself (it replaced the three-slide
 * "Send your first prompt" modal). ChatPane shows both under the message box
 * of someone's first new chat (firstPromptIntroGate.ts decides): the starters,
 * which type into the box, and the coach line, which is dismissed once and
 * never comes back. The greeting above the box is CleanStartGreeting's.
 */

/** Three starters picked from what setup heard. Choosing one types it into the box; it does not send. */
export function FirstChatStarters({ starters, picked, onPick }: { starters: readonly string[]; picked: string; onPick: (text: string) => void }) {
  return (
    <div className="first-chat-starters" data-first-chat-starters role="group" aria-label={tx('Ways to start')}>
      {starters.map((text, i) => (
        <button key={text} type="button" className="first-chat-starter" style={{ '--i': i } as React.CSSProperties} aria-pressed={picked === text} onClick={() => onPick(text)}>{text}</button>
      ))}
    </div>
  );
}

/** The one line of guidance under the starters. Closing it, or the first send, ends it for good. */
export function FirstChatCoach({ onClose }: { onClose: () => void }) {
  return (
    <div className="first-chat-coach" data-first-chat-coach role="note">
      <NekkoAvatar size={26} quiet />
      <p><b>{tx('Your turn.')}</b> {tx('Type anything, or pick one above. Drop files on the box any time; I’ll ask before I change anything.')}</p>
      <button type="button" className="first-chat-coach-close" aria-label={tx('Dismiss')} title={tx('Dismiss')} onClick={onClose}><CloseIcon className="h-3 w-3" /></button>
    </div>
  );
}
