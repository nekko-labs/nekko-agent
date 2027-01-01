import React, { useState } from 'react';
import { choiceSource, type PromptSource } from '../promptSource.js';
import { CheckIcon } from '../icons.js';
import { composeChoiceAnswer, nextUserMessage, parseChoiceAnswer, type ChoiceAnswer, type ReplyChoices as Choices } from '../replyChoices.js';

interface MessageLike { id: string; role: string; content: string }

/**
 * The chat a reply's choices answer into: its messages (to find the answer
 * that locks a block) and, where the person can write in it, a way to send.
 */
export interface ReplyChoicesChatValue {
  messages: readonly MessageLike[];
  /** Absent in a read-only chat: the block shows, but nothing can be sent. */
  send?: (text: string, source?: PromptSource) => void;
  /** A watch's wake-up is not the person's answer. */
  isWake?: (content: string) => boolean;
}

export const ReplyChoicesChat = React.createContext<ReplyChoicesChatValue | null>(null);

/** The saved reply a block belongs to. Only an agent's own reply sets it, so a block in a user message or a live turn is never sendable. */
export const ReplyChoicesMessage = React.createContext<string | null>(null);

/**
 * A reply's ```` ```choices ```` block (#5403): tick some, add a note, Send.
 * Once the person's next message exists the block locks and shows what that
 * message picked; nothing else is stored.
 */
export function ReplyChoicesCard({ choices, inline }: { choices: Choices; inline: (text: string) => React.ReactNode }) {
  const chat = React.useContext(ReplyChoicesChat);
  const messageId = React.useContext(ReplyChoicesMessage);
  const [ticked, setTicked] = useState<boolean[]>(() => choices.items.map((i) => i.suggested));
  const [note, setNote] = useState('');
  // Sent from here: locked at once, before the message reaches the transcript (a queued one may wait).
  const [sent, setSent] = useState<ChoiceAnswer | null>(null);
  const reply = chat && messageId ? nextUserMessage(chat.messages, messageId, chat.isWake) : null;
  const answered = reply !== null ? parseChoiceAnswer(reply, choices) ?? { picked: [] } : sent;
  const send = chat && messageId ? chat.send : undefined;

  if (answered || !send) {
    const picked = new Set(answered?.picked);
    return (
      <div className={`my-2 flex flex-col gap-1 ${answered ? 'fade-in' : ''}`} data-reply-choices={answered ? 'sent' : 'static'} role="group" aria-label={choices.title ?? 'Choices'}>
        {choices.title && <div className="font-medium" dir="auto">{inline(choices.title)}</div>}
        <ul className="flex flex-col gap-1" aria-label={answered ? 'What you picked' : undefined}>
          {choices.items.map((item, i) => {
            const on = picked.has(i);
            return (
              <li key={i} className={`flex items-start gap-2 ${answered && !on ? 'text-ink-faint' : ''}`} data-reply-choice-picked={answered ? String(on) : undefined} dir="auto">
                <span className="mt-1 flex h-3.5 w-3.5 shrink-0 items-center justify-center" style={{ color: 'var(--success)' }} aria-hidden>
                  {on ? <CheckIcon className="h-3.5 w-3.5" /> : !answered ? <span className="text-ink-faint">•</span> : null}
                </span>
                <span className="min-w-0">{inline(item.text)}{answered && <span className="sr-only">{on ? ' (picked)' : ' (not picked)'}</span>}</span>
              </li>
            );
          })}
        </ul>
        {answered?.note && <div className="text-ink-soft" dir="auto" data-reply-choices-note>Note: {answered.note}</div>}
      </div>
    );
  }

  const count = ticked.filter(Boolean).length;
  const labels = choices.items.filter((_, i) => ticked[i]).map((i) => i.text);
  const text = composeChoiceAnswer(labels, note);
  const submit = () => {
    if (!text) return;
    setSent({ picked: ticked.flatMap((on, i) => (on ? [i] : [])), note: note.trim() || undefined });
    send(text, choiceSource([{ labels, note }]));
  };
  return (
    <div className="my-2 flex flex-col gap-1" data-reply-choices="open" role="group" aria-label={choices.title ?? 'Choices'}>
      {choices.title && <div className="font-medium" dir="auto">{inline(choices.title)}</div>}
      {choices.items.map((item, i) => (
        <label key={i} className="reply-choice -mx-2 flex cursor-pointer items-start gap-2 rounded-lg px-2 py-1" dir="auto" data-reply-choice={i}>
          <input type="checkbox" className="reply-choice-box" checked={ticked[i]}
            onChange={(e) => { const on = e.currentTarget.checked; setTicked((t) => t.map((v, k) => (k === i ? on : v))); }} />
          <span className="min-w-0">{inline(item.text)}</span>
        </label>
      ))}
      <input type="text" className="quiet-field mt-1 py-1.5!" placeholder="Add a note (optional)" aria-label="Note" value={note} data-reply-choices-note-field
        onChange={(e) => setNote(e.currentTarget.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
      <div className="mt-1 flex items-center gap-2">
        {count > 0 && <span className="text-xs text-ink-faint" aria-live="polite">{count} of {choices.items.length}</span>}
        <button type="button" className="btn btn-primary ml-auto" disabled={!text} onClick={submit} data-reply-choices-send
          title={text ? 'Send your picks as your next message' : 'Tick something or add a note'}>Send</button>
      </div>
    </div>
  );
}
