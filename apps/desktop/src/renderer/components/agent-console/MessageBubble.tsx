import { CheckIcon, CopyIcon, ThoughtIcon } from '../../icons.js';
import React, { memo, useContext, useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '@nekko-agent/shared';
import { skillNamesOf } from '@nekko-agent/shared';
import { PartRedo, RedoAll, type PartRedoHandlers } from './PartRedo.js';
import { Markdown } from '../Markdown.js';
import { withRecommendedFixes } from '../../replyChoices.js';
import { ReplyChoicesMessage } from '../ReplyChoices.js';
import { ReplyArtifactCards, type ReplyCards } from '../../replyCards.js';
import { ReasoningBlock } from './ReasoningBlock.js';
import { ToolCard } from './ToolCard.js';
import { fmtDateTime, fmtTime, type Voice } from './transcript.js';
import { useRowState } from './rowState.js';
import { EditRequestContext } from './editRequest.js';
import { isRecoveryNotice, RecoveryNotice } from './RecoveryNotice.js';
import { isWatchWake } from '../../agentWatches.js';
import { WatchWakeRow } from './WatchRow.js';
import { DoneRow } from './TurnStatsLine.js';
import { UntestedRow } from './UntestedRow.js';
import { ClaudeCodeSpeaker, useClaudeCodeReply } from './ClaudeCodeResponse.js';
import { missingPicture, PictureNotHere } from './PictureNotHere.js';
import { PictureActionRow, PictureCompare, usePictures } from './PictureResult.js';
import { pictureId } from './photoStage.js';
import { formatBytes } from '../storageFormat.js';
import { useMotionAllowed, useWordFade } from './streamText.js';
import { tx } from '../../texts.js';

/**
 * One message. Memoized: a transcript row re-renders only when its message (or
 * a handler it was given) actually changes, not on every keystroke or token.
 */
export const MessageBubble = memo(function MessageBubble({
  message,
  pendingPrompt,
  voice,
  likelyNote,
  basePath,
  onResend,
  onReset,
  onCopyToComposer,
  onSplit,
  onDelete,
  onRestart,
  onImageClick,
  onImageContextMenu,
  partRedo,
  chronological,
  cards,
  streaming,
  stamp,
}: {
  message: ChatMessage;
  /** A first prompt awaiting receipt: do not mount Markdown resources yet. */
  pendingPrompt?: boolean;
  /** Its time, shown when the reader swipes the transcript left. Only text outside a transcript row (the live turn) needs it: a row carries its own. */
  stamp?: string;
  /** How this text reads in its turn: a note, something left for the reader, or the reply. */
  voice?: Voice;
  /** Text with no voice yet that reads like a progress note: drawn at a note's size. */
  likelyNote?: boolean;
  basePath?: string;
  onResend?: (id: string, text: string) => void;
  /** Rewind the chat to this message and re-run it (replaces the old Regenerate). */
  onReset?: (id: string, text: string) => void;
  /** Put this message's text and images into the composer, to reuse them. */
  onCopyToComposer?: (id: string) => void;
  /** Start a new chat from the conversation before this message, with it in the new composer. */
  onSplit?: (id: string) => void;
  /** Delete this message and the reply it got (offered on the latest user message only). */
  onDelete?: (id: string) => void;
  /** Keep the conversation up to this reply and drop what follows it. */
  onRestart?: (id: string) => void;
  onImageClick?: (src: string) => void;
  onImageContextMenu?: (e: React.MouseEvent, src: string) => void;
  /** Narration replies: redo a part and switch its versions. `redoing` is the part being read again, as `messageId:index`. */
  partRedo?: PartRedoHandlers & { redoing?: string | null };
  chronological?: boolean;
  /** A reply's file cards, drawn after the paragraph that names each file. Only the reply's own text gets them. */
  cards?: ReplyCards | null;
  /** The live reply being written right now: its words fade in (#4676). */
  streaming?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const textRef = useRef<HTMLDivElement>(null);
  const fading = useMotionAllowed(!!streaming);
  useWordFade(textRef, fading);
  // Kept per transcript row, so an edit in progress survives the row scrolling
  // out of the window and back.
  const [editing, setEditing] = useRowState('editing', false);
  const isUser = message.role === 'user';
  const claudeCode = useClaudeCodeReply(message.turnStats);
  const displayText = isUser && message.skill ? message.skill.input : message.content;
  // Edit, Reset here and Split here re-send words and pictures only: on a message carrying an
  // imported chat's attachments they would drop them without saying so, so they are not offered.
  const resendable = !message.attachments?.length;
  const [draft, setDraft] = useRowState('edit-draft', displayText);
  const editRequest = useContext(EditRequestContext);
  const editAsked = !!onResend && editRequest?.messageId === message.id;
  useEffect(() => {
    if (!editAsked) return;
    // Already being edited: keep what was typed.
    if (!editing) { setDraft(displayText); setEditing(true); }
    editRequest?.taken();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editAsked]);
  if (message.role === 'tool') return null;
  if (isRecoveryNotice(message)) return <RecoveryNotice />;
  // A watch's wake-up is the agent continuing itself: a step, not your message.
  if (isUser && !editing && isWatchWake(message.content)) return <WatchWakeRow content={message.content} createdAt={message.createdAt} />;
  // Animate only genuinely-new content (the optimistic user bubble and the live
  // stream). Persisted messages render statically, so the optimistic→saved and
  // live→saved swaps at the end of a turn don't replay the entrance.
  // LiveTurn keys its text blocks `live_<n>`, one per narration block of the run.
  const entering = message.id === 'tmp' || message.id === 'live' || message.id.startsWith('live_');
  // Only a saved reply's choices can be sent (#5403): a live turn's or your own message's stay a plain list.
  const choicesId = !isUser && !entering ? message.id : null;
  const replyText = choicesId && message.role === 'assistant' && !message.interrupted
    ? withRecommendedFixes(message.content) : message.content;
  const copy = () => {
    navigator.clipboard?.writeText(message.content).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); });
  };

  if (editing) {
    return (
      <div className="flex justify-end">
        <div className="w-full max-w-[85%]">
          {/* The pictures ride along with the edit: Save & send re-sends them. */}
          {message.images?.length ? (
            <div className="mb-1 flex flex-wrap justify-end gap-2" title="These images are sent again with your edit">
              {message.images.map((image, i) => {
                const missing = missingPicture(image);
                return missing
                  ? <PictureNotHere key={`missing-${i}`} why={missing} className="h-12 w-12 rounded-md" />
                  : <img decoding="async" key={`${image.slice(0, 24)}-${i}`} src={image} alt={`Attached image ${i + 1}`} className="h-12 w-12 rounded-md object-cover" />;
              })}
            </div>
          ) : null}
          <textarea className="input max-h-48 min-h-[60px] resize-none text-sm" value={draft} autoFocus onChange={(e) => setDraft(e.target.value)} />
          <div className="mt-1 flex justify-end gap-2">
            <button className="btn btn-ghost py-1 text-xs" onClick={() => { setEditing(false); setDraft(displayText); }}>Cancel</button>
            <button className="btn btn-primary py-1 text-xs" onClick={() => { setEditing(false); onResend?.(message.id, draft); }}>Save &amp; send</button>
          </div>
        </div>
      </div>
    );
  }

  // In chronological mode, render reasoning, tools, and text as separate
  // interleaved blocks so the layout is consistent with the live streaming view.
  if (chronological && !isUser) {
    const parts: React.ReactNode[] = [];
    if (message.reasoning) {
      parts.push(<ReasoningBlock key="reasoning" text={message.reasoning} live={false} duration={message.reasoningSeconds ?? null} />);
    }
    const hasText = displayText && !message.transcript;
    if (hasText || message.attachments?.length) {
      parts.push(
        <div key="text" className={`group ${entering ? 'fade-in ' : ''}flex justify-start`} data-vt-stamp={stamp || undefined}>
          <div className="msg-ai" data-voice={voice} data-likely-note={likelyNote || undefined}>
            {!entering && claudeCode && <ClaudeCodeSpeaker />}
            {voice === 'working' && <ThoughtIcon className="msg-voice-icon" />}
            {message.attachments?.length ? <AttachedTexts attachments={message.attachments} /> : null}
            {hasText && <div data-chat-search-text className={fading ? 'word-fade' : undefined} ref={textRef}><ReplyArtifactCards.Provider value={cards ?? null}><ReplyChoicesMessage.Provider value={choicesId}><Markdown basePath={basePath} text={replyText} topics askTail={voice === 'reply' || voice === 'attention'} runnable /></ReplyChoicesMessage.Provider></ReplyArtifactCards.Provider></div>}
            {/* A note between steps is not the end of anything. */}
            {!entering && <DoneRow done={!message.interrupted && !message.toolCalls?.length && voice !== 'working' && voice !== 'attention'} stats={message.turnStats} />}
            {!entering && !message.interrupted && <ReplyChoicesMessage.Provider value={message.id}><UntestedRow untested={message.turnStats?.untested} /></ReplyChoicesMessage.Provider>}
            {hasText && message.content && (
              // A note between steps floats its actions over its corner rather than holding an empty line open below it.
              <div className={`${voice === 'working' ? 'absolute right-0 top-0 rounded bg-surface px-1.5 py-0.5 touch:static touch:mt-1 touch:bg-transparent touch:p-0' : 'mt-1'} flex gap-3 text-2xs text-ink-faint opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 touch:opacity-70`} data-message-actions>
                <button onClick={copy} title={tx('Copy message')} className="inline-flex items-center gap-1 hover:text-ink">{copied ? <CheckIcon className="h-3 w-3" /> : <CopyIcon className="h-3 w-3" />}{copied ? tx('Copied') : tx('Copy')}</button>
                {onRestart && (
                  <button onClick={() => onRestart(message.id)} title="Keep the chat up to this reply and delete everything after it" className="hover:text-ink" data-message-restart>
                    Restart from here
                  </button>
                )}
              </div>
            )}
          </div>
        </div>,
      );
    }
    if (message.toolCalls?.length) {
      message.toolCalls.forEach((c) => parts.push(<ToolCard key={c.id} call={c} />));
    }
    if (message.images?.length) parts.push(<GeneratedImages key="images" message={message} entering={entering} onImageClick={onImageClick} onImageContextMenu={onImageContextMenu} />);
    if (message.audio?.length || message.spoken?.convert || message.voiceOver) parts.push(<Narration key="audio" message={message} entering={entering} partRedo={partRedo} />);
    if (message.transcript) parts.push(<TranscriptReply key="transcript" transcript={message.transcript} text={message.content} entering={entering} />);
    return <>{parts}</>;
  }

  return (
    <div className={`group ${entering ? 'fade-in ' : ''}flex ${isUser ? 'justify-end' : 'justify-start'}`}>
      <div className={isUser ? 'msg-user' : 'msg-ai'}>
        {!isUser && !entering && claudeCode && <ClaudeCodeSpeaker />}
        {isUser && message.skill && (
          <div className="mb-2 flex flex-wrap gap-2">
            {skillNamesOf(message.skill).map((name) => (
              <span key={name} className="skill-pill inline-flex text-2xs">
                <span className="skill-pill-slash">/</span>{name}
              </span>
            ))}
          </div>
        )}
        {isUser && message.videos?.length ? (
          <div className="mb-2 flex flex-wrap gap-2">
            {message.videos.map((video, i) => (
              <video
                key={`${video.slice(0, 24)}-${i}`}
                src={video}
                controls
                playsInline
                preload="metadata"
                className="max-h-[220px] max-w-full rounded-lg bg-black"
                title={`Attached video ${i + 1}`}
              />
            ))}
          </div>
        ) : null}
        {isUser && message.images?.length ? (
          <div className="mb-2 flex flex-wrap gap-2">
            {message.images.map((image, i) => {
              // A synced chat's picture still on its way, or left out by an older sync (#3298).
              const missing = missingPicture(image);
              if (missing) return <PictureNotHere key={`missing-${i}`} why={missing} className="h-[104px] w-[104px] rounded-lg" />;
              return (
                <img
                  key={`${image.slice(0, 24)}-${i}`}
                  src={image}
                  loading="lazy" decoding="async"
                  alt={`Attached image ${i + 1}`}
                  className="h-[104px] w-[104px] cursor-pointer rounded-lg object-cover"
                  onClick={() => onImageClick?.(image)}
                  onContextMenu={(e) => onImageContextMenu?.(e, image)}
                  title="Click to preview · right-click to copy or save"
                />
              );
            })}
          </div>
        ) : null}
        {message.attachments?.length ? <AttachedTexts attachments={message.attachments} /> : null}
        {!isUser && message.reasoning && (
          <ReasoningBlock text={message.reasoning} live={false} duration={message.reasoningSeconds ?? null} />
        )}
        {/* Your own messages render as markdown too: people type dashed lists and
            `code` in the composer and expect them to come out formatted. */}
        {message.transcript && <TranscriptReply transcript={message.transcript} text={message.content} entering={entering} />}
        {displayText && !message.transcript && (pendingPrompt
          ? <div data-chat-search-text className="whitespace-pre-wrap break-words">{displayText}</div>
          : <div data-chat-search-text><ReplyArtifactCards.Provider value={isUser ? null : cards ?? null}><ReplyChoicesMessage.Provider value={choicesId}><Markdown basePath={basePath} text={isUser ? displayText : replyText} runnable={!isUser} /></ReplyChoicesMessage.Provider></ReplyArtifactCards.Provider></div>)}
        {message.toolCalls?.map((c) => <ToolCard key={c.id} call={c} />)}
        {!isUser && !entering && <DoneRow done={!message.interrupted && !message.toolCalls?.length} stats={message.turnStats} />}
        {!isUser && !entering && !message.interrupted && <ReplyChoicesMessage.Provider value={message.id}><UntestedRow untested={message.turnStats?.untested} /></ReplyChoicesMessage.Provider>}
        {(displayText && message.content || (isUser && (message.images?.length || message.videos?.length))) && (
          <div className={`mt-1 flex items-center gap-3 text-2xs text-ink-faint opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 touch:opacity-70 ${isUser ? 'justify-end' : ''}`}>
            {isUser && message.createdAt > 0 && (
              <span className="text-ink-faint/70" title={fmtDateTime(message.createdAt)}>{fmtTime(message.createdAt)}</span>
            )}
            <button onClick={copy} title={tx('Copy prompt')} className="inline-flex items-center gap-1 hover:text-ink">{copied ? <CheckIcon className="h-3 w-3" /> : <CopyIcon className="h-3 w-3" />}{copied ? tx('Copied') : tx('Copy')}</button>
            {resendable && onResend && <button onClick={() => { setDraft(displayText); setEditing(true); }} title="Edit & resend" className="hover:text-ink">Edit</button>}
            {!isUser && onRestart && (
              <button onClick={() => onRestart(message.id)} title="Keep the chat up to this reply and delete everything after it" className="hover:text-ink" data-message-restart>
                Restart from here
              </button>
            )}
            {resendable && onReset && (
              <button
                onClick={() => onReset(message.id, displayText)}
                title="Rewind the chat to this message and re-run it (its images are sent again)"
                className="hover:text-ink"
              >
                Reset here
              </button>
            )}
            {onDelete && (
              <button
                onClick={() => onDelete(message.id)}
                title="Delete this message and the reply it got, for example a picture this model cannot take"
                className="hover:text-[var(--danger)]"
                data-message-delete
              >
                Delete
              </button>
            )}
            {resendable && onSplit && (
              <button
                onClick={() => onSplit(message.id)}
                title="Start a new chat with the conversation before this message, and this message (with its images) waiting in its message box"
                className="hover:text-ink"
              >
                Split here
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

/**
 * The picture an image chat made, at a readable size, with how it was made
 * underneath: enough to reproduce it (model, size, steps, CFG and the seed
 * actually used) and to see what it cost in time.
 */
/** What a narration was read with, as a quiet line under the player. */
/** A voice id as people read it: `kokoro:bf_emma` is "Emma (Kokoro)". */
export function voiceLabel(id: string | null | undefined): string {
  if (!id) return 'System voice';
  const kokoro = /^kokoro:[a-z]{2}_(.+)$/.exec(id);
  return kokoro ? `${kokoro[1].charAt(0).toUpperCase()}${kokoro[1].slice(1)} (Kokoro)` : id;
}

export function spokenSummary(spoken: NonNullable<ChatMessage['spoken']>): string {
  if (spoken.convert) return `Converted ${spoken.convert.source} to ${spoken.convert.voice} · ${spoken.format.toUpperCase()}`;
  const bits = [voiceLabel(spoken.voiceId), `${spoken.speed}×`, spoken.format.toUpperCase()];
  if (spoken.askedFormat !== spoken.format) bits[2] += ` (${spoken.askedFormat.toUpperCase()} needs ffmpeg: Settings › Voice downloads)`;
  return bits.join(' · ');
}

const STEP_CHIPS: Record<NonNullable<ChatMessage['edited']>['steps'][number], string> = {
  fillers: 'Ums and uhs removed', cuts: 'Parts cut', highpass: 'Rumble cut', denoise: 'Noise reduced', pauses: 'Pauses shortened', loudness: 'Loudness evened',
};

const ORIGINAL_WORDS = { lower: 'Original lowered', mute: 'Original muted', keep: 'Original kept' } as const;

/** What a voice over was made with, as the quiet line under it. */
export function voiceOverSummary(v: NonNullable<ChatMessage['voiceOver']>): string {
  const bits = [voiceLabel(v.voiceId), ORIGINAL_WORDS[v.original]];
  if (v.subtitleMode === 'burned') bits.push('Subtitles burned in');
  else if (v.subtitles) bits.push('Subtitles');
  bits.push(v.format.toUpperCase());
  if (v.encoder) bits.push(`picture converted (${v.encoder})`);
  return bits.join(' \u00B7 ');
}

/** One line that did not fit, for the note under a voice over. */
export function misfitNote(m: NonNullable<ChatMessage['voiceOver']>['didNotFit'][number]): string {
  return m.cut ? `Line ${m.line} (${clock(m.start)}) runs past the end of the video and is cut.` : `Line ${m.line} (${clock(m.start)}) runs ${m.over} s past its room.`;
}

/** The lines still listed as running long: the ones the person has not let run over. */
export const stillLong = (v: NonNullable<ChatMessage['voiceOver']>) => v.didNotFit.filter((m) => !v.accepted?.includes(m.line - 1));

const FIXES: ReadonlyArray<{ fix: 'trim' | 'speed' | 'over'; label: string; all: string; title: string }> = [
  { fix: 'trim', label: 'Shorten', all: 'Shorten all', title: 'Ask the chat model for shorter words, then speak them again' },
  { fix: 'speed', label: 'Speed up', all: 'Speed up all', title: 'Speak faster than usual, up to 1.6\u00D7' },
  { fix: 'over', label: 'Let it run over', all: 'Let all run over', title: 'Keep the line as it is' },
];

/**
 * The lines that run long. With Runs long on "Ask me" each comes with one-tap fixes:
 * shorten the words with the chat model, speed it up, or let it run over.
 */
function RunsLongList({ messageId, voiceOver, handlers }: { messageId: string; voiceOver: NonNullable<ChatMessage['voiceOver']>; handlers?: PartRedoHandlers & { redoing?: string | null } }) {
  const long = stillLong(voiceOver);
  if (!long.length) return null;
  const ask = voiceOver.runsLong === 'ask' && !!handlers?.onFit;
  const busy = !!handlers?.redoing;
  const go = (fix: 'trim' | 'speed' | 'over', lines?: number[]) => void handlers?.onFit?.(messageId, fix, lines).catch(() => {});
  return (
    <div className="flex flex-col gap-1" data-voiceover-misfits-block>
      <ul className="flex flex-col gap-1 text-2xs text-ink-soft" data-voiceover-misfits>
        {long.map((m) => (
          <li key={m.line} className="flex flex-wrap items-baseline gap-x-3">
            <span>{misfitNote(m)}</span>
            {ask && FIXES.map((f) => (
              <button key={f.fix} type="button" className="text-accent hover:underline disabled:opacity-40" disabled={busy} title={f.title}
                data-voiceover-fix={f.fix} data-voiceover-fix-line={m.line} onClick={() => go(f.fix, [m.line - 1])}>{f.label}</button>
            ))}
          </li>
        ))}
      </ul>
      {handlers?.redoing === `${messageId}:fit` && <span className="text-2xs text-ink-faint" role="status">{tx('Updating voice over…')}</span>}
      {ask && long.length > 1 && (
        <div className="flex flex-wrap gap-x-3 text-2xs" data-voiceover-fix-all>
          {FIXES.map((f) => <button key={f.fix} type="button" className="text-accent hover:underline disabled:opacity-40" disabled={busy} title={f.title} data-voiceover-fix-all-of={f.fix} onClick={() => go(f.fix)}>{f.all}</button>)}
        </div>
      )}
    </div>
  );
}

/** The before and after line of an edit: length, then loudness when it was measured. */
export function editedSummary(e: NonNullable<ChatMessage['edited']>): string {
  const bits = [`${clock(e.beforeSeconds)} \u2192 ${clock(e.afterSeconds)}`];
  if (e.fillers === 0) bits.push('no ums or uhs found');
  else if (e.fillers) bits.push(`${e.fillers} ${e.fillers === 1 ? 'um or uh' : 'ums and uhs'} removed`);
  if (e.beforeLufs !== null && e.afterLufs !== null) bits.push(`${e.beforeLufs} \u2192 ${e.afterLufs} LUFS`);
  bits.push(e.format.toUpperCase());
  if (e.askedFormat !== e.format && !e.video) bits[bits.length - 1] += ` (${e.askedFormat.toUpperCase()} needs ffmpeg: Settings \u203A Voice downloads)`;
  if (e.encoder) bits.push(`picture re-encoded (${e.encoder})`);
  return bits.join(' \u00B7 ');
}

const clock = (secs: number) => `${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}`;

/**
 * A voice chat's reply: the recording, a Save link, what it was read with,
 * and the script by part (folded), so a part can be checked against the audio.
 */
function Narration({ message, entering, partRedo }: { message: ChatMessage; entering: boolean; partRedo?: PartRedoHandlers & { redoing?: string | null } }) {
  const spoken = message.spoken;
  const edited = message.edited;
  const voiceOver = message.voiceOver;
  const player = useRef<HTMLAudioElement>(null);
  // A part with a known start plays from there.
  const playFrom = (start: number) => {
    const a = player.current;
    if (!a) return;
    a.currentTime = start;
    void a.play().catch(() => {});
  };
  return (
    <div className={`${entering ? 'fade-in ' : ''}flex w-full max-w-[560px] flex-col gap-1.5`} data-narration>
      {(message.audio ?? []).map((a, i) => (
        <div key={`${message.id}-${i}`} className="flex items-center gap-2">
          {a.mime.startsWith('video/')
            ? <video src={a.src} controls preload="metadata" className="max-h-64 min-w-0 flex-1 rounded-lg" aria-label={`${voiceOver ? 'Voice over' : 'Edited'} video ${i + 1}`} />
            : <audio ref={i === 0 ? player : undefined} src={a.src} controls preload="metadata" className="h-9 min-w-0 flex-1" aria-label={`${edited ? 'Edited recording' : voiceOver ? 'Voice over' : 'Narration'} ${i + 1}`} />}
          <a href={a.src} download={a.name} className="shrink-0 text-2xs text-ink-soft underline-offset-2 hover:underline">{tx('Save')}</a>
        </div>
      ))}
      {spoken?.convert?.path && (
        <div className="flex items-center gap-2 text-xs text-ink-soft" data-converted-file>
          <span className="min-w-0 flex-1 truncate">{tx('Saved next to the original as {file}', { file: spoken.convert.path.split(/[\\/]/).pop() ?? '' })}</span>
          <button type="button" className="shrink-0 text-2xs text-accent hover:underline" onClick={() => void window.nekko.openPath(spoken.convert!.path!)}>{tx('Open')}</button>
        </div>
      )}
      {edited && (
        <div className="flex flex-col gap-1" data-edited>
          <div className="flex flex-wrap gap-1.5" data-edited-steps>
            {edited.steps.map((s) => <span key={s} className="text-2xs text-ink-soft">{STEP_CHIPS[s]}</span>)}
          </div>
          <div className="text-2xs text-ink-faint" data-edited-summary>{editedSummary(edited)}</div>
        </div>
      )}
      {voiceOver?.path && (
        <div className="flex items-center gap-2 text-xs text-ink-soft" data-converted-file>
          <span className="min-w-0 flex-1 truncate">{tx('Saved next to the original as {file}', { file: voiceOver.path.split(/[\\/]/).pop() ?? '' })}</span>
          <button type="button" className="shrink-0 text-2xs text-accent hover:underline" onClick={() => void window.nekko.openPath(voiceOver.path!)}>{tx('Open')}</button>
        </div>
      )}
      {voiceOver && (
        <div className="flex flex-col gap-1" data-voiceover>
          <div className="text-2xs text-ink-faint" data-voiceover-summary>{voiceOverSummary(voiceOver)}</div>
          {voiceOver.subtitleNote && <div className="text-2xs text-ink-soft" data-voiceover-subtitle-note>{voiceOver.subtitleNote}</div>}
          {voiceOver.runsLongNote && <div className="text-2xs text-ink-soft" data-voiceover-long-note>{voiceOver.runsLongNote}</div>}
          <RunsLongList messageId={message.id} voiceOver={voiceOver} handlers={partRedo} />
          {voiceOver.files.length > 0 && (
            <div className="flex gap-3 text-2xs text-ink-soft">
              {voiceOver.files.map((f) => <a key={f.format} href={f.src} download={f.name} className="underline-offset-2 hover:underline" data-voiceover-save={f.format}>Save {f.format.toUpperCase()}</a>)}
            </div>
          )}
          <details className="text-xs text-ink-soft">
            <summary className="cursor-pointer select-none text-2xs text-ink-faint">Script · {voiceOver.lines.length === 1 ? '1 line' : `${voiceOver.lines.length} lines`}</summary>
            {partRedo && voiceOver.lines.length > 1 && voiceOver.lines.every((l) => l.versions?.length) && <div className="mt-1"><RedoAll messageId={message.id} kind="line" handlers={partRedo} busy={!!partRedo.redoing} /></div>}
            <ol className="mt-1 flex list-decimal flex-col gap-1.5 pl-5">
              {voiceOver.lines.map((l, i) => (
                <li key={i}><span className="mr-1.5 font-mono text-2xs text-ink-faint">{clock(l.start)}</span>{l.text}
                  {partRedo && l.versions?.length ? <PartRedo messageId={message.id} index={i} part={l} handlers={partRedo} busy={!!partRedo.redoing} kind="line" /> : null}
                </li>
              ))}
            </ol>
          </details>
        </div>
      )}
      {spoken && <div className="text-2xs text-ink-faint" data-spoken-settings>{spokenSummary(spoken)}</div>}
      {spoken?.parts.length ? (
        <details className="text-xs text-ink-soft">
          <summary className="cursor-pointer select-none text-2xs text-ink-faint">Script · {spoken.parts.length === 1 ? '1 part' : `${spoken.parts.length} parts`}</summary>
          {partRedo && spoken.parts.length > 1 && spoken.parts.every((p) => p.versions?.length) && <div className="mt-1"><RedoAll messageId={message.id} kind="part" handlers={partRedo} busy={!!partRedo.redoing} /></div>}
          <ol className="mt-1 flex list-decimal flex-col gap-1.5 pl-5">
            {spoken.parts.map((p, i) => (
              <li key={i}>
                {p.start !== undefined && (
                  <button type="button" className="mr-1.5 font-mono text-2xs text-accent hover:underline" data-part-start={p.start}
                    title={`Play from ${clock(p.start)}`} onClick={() => playFrom(p.start!)}>{clock(p.start)}</button>
                )}
                {p.title && <span className="font-medium text-ink">{p.title}: </span>}{p.text}
                {partRedo && p.versions?.length ? <PartRedo messageId={message.id} index={i} part={p} handlers={partRedo} busy={!!partRedo.redoing} /> : null}
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </div>
  );
}

/** `00:01:05`, as the transcript files write times. */
export const transcriptTime = (secs: number) => {
  const t = Math.max(0, Math.floor(secs));
  return [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60].map((n) => String(n).padStart(2, '0')).join(':');
};

/** What a transcript was made with, as the quiet line under it. */
export function transcriptSummary(t: NonNullable<ChatMessage['transcript']>): string {
  const bits = [t.source, clock(t.duration), t.speakers ? `${t.speakers} ${t.speakers === 1 ? 'speaker' : 'speakers'}` : 'Speakers not named', t.language ?? 'Language detected'];
  return bits.join(' · ');
}

/**
 * A Transcribe reply: the transcript by paragraph (time, speaker, words), what
 * it was made from, and its TXT and SRT downloads. The text is also the
 * message's content, so Copy and search still work on it.
 */
function TranscriptReply({ transcript: t, text, entering }: { transcript: NonNullable<ChatMessage['transcript']>; text: string; entering: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className={`${entering ? 'fade-in ' : ''}flex w-full max-w-[640px] flex-col gap-2`} data-transcript>
      <div className="text-2xs text-ink-faint" data-transcript-summary>Transcribe · Whisper{t.speakers ? ' + speaker labels' : ''} · this computer</div>
      <div className="flex flex-col gap-1.5 text-sm" data-chat-search-text>
        {t.paragraphs.map((p, i) => (
          <p key={i} className="grid grid-cols-[auto_auto_1fr] items-baseline gap-x-3" data-transcript-line>
            {t.timestamps ? <span className="font-mono text-2xs text-ink-faint">{transcriptTime(p.start)}</span> : <span />}
            {p.speaker ? <span className="text-xs font-medium text-ink-soft">{p.speaker}</span> : <span />}
            <span className="min-w-0 text-ink">{p.text}</span>
          </p>
        ))}
      </div>
      <div className="text-2xs text-ink-faint" data-transcript-used>{transcriptSummary(t)}</div>
      <div className="flex flex-wrap items-center gap-3 text-2xs text-ink-soft">
        {t.files.map((f) => <a key={f.format} href={f.src} download={f.name} className="underline-offset-2 hover:underline" data-transcript-save={f.format}>Save {f.format.toUpperCase()}</a>)}
        <button type="button" className="underline-offset-2 hover:underline" onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); }); }}>{copied ? tx('Copied') : tx('Copy')}</button>
      </div>
    </div>
  );
}

function GeneratedImages({ message, entering, onImageClick, onImageContextMenu }: {
  message: ChatMessage;
  entering: boolean;
  onImageClick?: (src: string) => void;
  onImageContextMenu?: (e: React.MouseEvent, src: string) => void;
}) {
  const g = message.generated;
  const model = g?.modelId.split('/').pop();
  // A Photo chat's own actions; anywhere else a picture is only shown.
  const pictures = usePictures();
  const [comparing, setComparing] = useState<number | null>(null);
  const large = pictures?.openIn;
  const shape = g ? { aspectRatio: `${g.width} / ${g.height}` } : undefined;
  return (
    <div className={`${entering ? 'fade-in ' : ''}flex flex-col items-start gap-2`}>
      {message.images!.map((image, i) => {
        const key = `${message.id}-${i}`;
        const why = missingPicture(image);
        if (why) return <PictureNotHere key={key} why={why} className="w-full max-w-[512px] rounded-xl" style={{ aspectRatio: g ? `${g.width} / ${g.height}` : '1 / 1' }} />;
        const id = pictureId(message.id, i);
        const version = pictures?.versions.get(id);
        const beside = version && large;
        return (
          <div key={key} className="flex w-full flex-col items-start gap-2" data-picture>
            {comparing === i && !beside && version?.from[0] ? (
              <PictureCompare before={version.from[0]} after={image} className="w-full max-w-[512px]" style={shape} />
            ) : (
              <img
                loading={g ? 'lazy' : 'eager'} decoding="async"
                src={image}
                alt={g ? `Generated ${g.video ? 'clip' : 'image'}, ${g.width}×${g.height}` : 'Generated image'}
                className={`h-auto w-full ${beside ? 'max-w-[200px]' : 'max-w-[512px]'} cursor-pointer rounded-xl border ${beside && beside.id === id ? 'border-accent' : 'border-line'}`}
                style={shape}
                onClick={() => (beside ? beside.choose(id) : onImageClick?.(image))}
                onContextMenu={(e) => onImageContextMenu?.(e, image)}
                title={beside ? 'Show it beside the chat · right-click to copy or save' : 'Click to preview · right-click to copy or save'}
                data-picture-image
              />
            )}
            {version && pictures && !beside && <PictureActionRow version={version} actions={pictures} comparing={comparing === i} onCompare={(on) => setComparing(on ? i : null)} />}
          </div>
        );
      })}
      {g && (
        <p className="text-2xs text-ink-faint">
          {model} · {g.width}×{g.height}{g.video?.frames && g.video.fps ? ` · ${g.video.frames} frames at ${g.video.fps} fps (${(g.video.frames / g.video.fps).toFixed(1)} s clip)` : g.video ? ' · clip' : ''} · {g.steps} steps · CFG {g.cfgScale} · seed {g.seed} · {(g.ms / 1000).toFixed(1)}s
        </p>
      )}
    </div>
  );
}

/**
 * The documents attached to a message in an imported chat (#4097): closed, by name and size;
 * open, their text as plain text. Never rendered as markup and never run.
 */
function AttachedTexts({ attachments }: { attachments: NonNullable<ChatMessage['attachments']> }) {
  return (
    <div className="mb-2 flex flex-col gap-2 text-start">
      {attachments.map((a, i) => (
        <details key={`${a.name}-${i}`} className="min-w-0">
          <summary className="cursor-pointer text-xs text-ink-soft hover:text-ink">{a.name}<span className="text-ink-faint"> · {formatBytes(new TextEncoder().encode(a.text).length)}</span></summary>
          <pre className="models-open-in mt-1 max-h-[320px] overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-ink">{a.text}</pre>
        </details>
      ))}
    </div>
  );
}
