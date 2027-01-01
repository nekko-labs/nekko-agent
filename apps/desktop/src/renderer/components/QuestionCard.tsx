import React, { useCallback, useMemo, useRef, useState } from 'react';
import { ClipPicker } from './ClipPicker.js';
import { choiceSource, type PromptSource } from '../promptSource.js';
import type { AskAction, AskAnswer, AskOption, AskQuestion, AskRequest, RemoteRepo } from '@nekko-agent/shared';
import { ChevronIcon } from '../icons.js';
import { RepoBrowser } from './RepoBrowser.js';

/**
 * What a host does for an option's environment action (#2404). Each returns
 * the line the agent reads alongside the answer. `run` returns an empty string
 * for a no-op or null if the picker was cancelled, which keeps the card open.
 */
export interface QuestionActions {
  run: (action: Exclude<AskAction, { kind: 'connectRepo' }>) => Promise<string | null>;
  addRepo: (repo: RemoteRepo) => Promise<string>;
  connect: () => void;
}
import { ASK_OTHER_LABEL, ASK_PHOTO_MAX_BYTES, isAskComplete } from '@nekko-agent/shared';

/**
 * The agent's question, asked one at a time.
 *
 * Four questions on one card is a form, and people read forms by skimming them
 * and answering the first one properly. So this walks: one question fills the
 * card, you pick, you hit Next, the next one takes its place. The step you are
 * on is the only thing to think about, and the page count says how much is left
 * so it never feels open-ended.
 *
 * Options are a vertical list, full width, never wrapping into a second column.
 * A wrapped grid makes the eye jump and hides the long option behind an
 * ellipsis; a list is read top to bottom at a glance, has room for the
 * one-line description that makes the choice meaningful, and answers to arrow
 * keys and number keys the way a list should.
 *
 * Skip clears only the current page, preserving every other answer. The last
 * page submits all choices (or resolves with no answers if every page was skipped).
 */
/** A paid cloud clip's choice gets its own card with a live total; anything else the stepper. */
export function QuestionCard(props: Parameters<typeof StepQuestionCard>[0]) {
  if (props.request.clip) return <ClipPicker request={props.request} onAnswer={props.onAnswer} onSkip={props.onSkip} />;
  return <StepQuestionCard {...props} />;
}

function StepQuestionCard({
  request,
  onAnswer,
  onSkip,
  compact = false,
  tone = 'attention',
  actions,
}: {
  request: AskRequest;
  onAnswer: (answers: AskAnswer[], source?: PromptSource) => void | Promise<void>;
  onSkip: () => void | Promise<void>;
  /** Board cards are narrower and sit among other cards, so they sit tighter. */
  compact?: boolean;
  /**
   * Unanswered questions default to the orange attention highlight.
   * An explicit accent tone is available for branded surfaces.
   */
  tone?: 'accent' | 'attention';
  /** Runs options' environment actions. Without it they are plain answers. */
  actions?: QuestionActions;
}) {
  const [step, setStep] = useState(0);
  const [sending, setSending] = useState(false);
  const [photo, setPhoto] = useState<{ name: string; image: string } | null>(null);
  const photoRef = useRef(photo);
  const fileInput = useRef<HTMLInputElement>(null);
  const readVersion = useRef(0);
  const [readingPhoto, setReadingPhoto] = useState(false);
  const [error, setError] = useState('');
  const submitted = useRef(false);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [otherOpen, setOtherOpen] = useState<Record<string, boolean>>({});
  /** Which row the keyboard is on. Follows the mouse so the two never disagree. */
  const [cursor, setCursor] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const acting = useRef(false);
  // Mirrors of the two answer stores, written by the same handlers that set
  // them so they are current *within* an event rather than one render behind.
  // A pick and a send can land in the same keystroke; see `goNext`.
  const pickedRef = useRef(picked);
  const notesRef = useRef(notes);
  /** What each question's action did, keyed by question, sent with its answer. */
  const actionNotes = useRef<Record<string, { label: string; note: string }>>({});
  /** The question whose "add a repository" answer is showing the repository list. */
  const [repoFor, setRepoFor] = useState<string | null>(null);

  const total = request.questions.length;
  const index = Math.min(step, total - 1);
  const q = request.questions[index] as AskQuestion;
  const last = index === total - 1;
  const photoReason = index === 0 ? request.photoReason : undefined;
  const changePhoto = (next: typeof photo) => {
    photoRef.current = next;
    setPhoto(next);
  };
  const readPhoto = (file?: File) => {
    if (!file) return;
    setError('');
    if (!['image/png', 'image/jpeg'].includes(file.type) || Math.ceil(file.size / 3) * 4 + 24 > ASK_PHOTO_MAX_BYTES) {
      setError('Choose a PNG or JPEG under 1.5 MB, or continue without a photo.');
      return;
    }
    const version = ++readVersion.current;
    const reader = new FileReader();
    setReadingPhoto(true);
    reader.onloadend = () => {
      if (version !== readVersion.current) return;
      setReadingPhoto(false);
      if (typeof reader.result !== 'string') {
        setError('Could not read that photo. Try another or continue without it.');
        return;
      }
      changePhoto({ name: file.name, image: reader.result });
    };
    reader.readAsDataURL(file);
  };

  const answers = useMemo<AskAnswer[]>(
    () => toAnswers(request.questions, picked, notes),
    [request.questions, picked, notes],
  );
  const complete = isAskComplete(request, withPhoto(request, answers, photo?.image));
  const chosen = picked[q.id] ?? [];
  const note = notes[q.id] ?? '';
  const otherShown = !!otherOpen[q.id] || !!note;
  const actionKind = actions && pendingAction(q, chosen, actionNotes.current)?.action?.kind;
  const actionLabel = actionKind === 'pickFolder' ? 'Choose folder…'
    : actionKind === 'addFolder' ? 'Add folder'
      : actionKind === 'connectRepo' ? 'Choose repository…' : undefined;
  const offersFolder = actions && q.options.some(o => o.action?.kind === 'pickFolder' || o.action?.kind === 'addFolder');
  const hasAnswer = chosen.length > 0 || !!note.trim() || !!(photoReason && photo);
  /** The option rows plus the "Something else" row the keyboard also walks. */
  const rowCount = q.options.length + 1;

  // Incoming questions never take the keyboard from another composer or field.
  // Only an explicit step change inside this card transfers focus to its root,
  // before the keyed step unmounts the control the user was interacting with.
  const showStep = useCallback((next: number) => {
    const root = rootRef.current;
    if (root?.contains(document.activeElement)) root.focus({ preventScroll: true });
    setCursor(0);
    setError('');
    setStep(next);
  }, []);

  const toggle = useCallback(
    (label: string) => {
      const current = pickedRef.current[q.id] ?? [];
      const next = { ...pickedRef.current, [q.id]: togglePick(current, label, !!q.multiSelect) };
      pickedRef.current = next;
      setPicked(next);
    },
    [q.id, q.multiSelect],
  );

  const setNote = useCallback(
    (value: string) => {
      const next = { ...notesRef.current, [q.id]: value };
      notesRef.current = next;
      setNotes(next);
    },
    [q.id],
  );

  /**
   * Advance, or send if this was the last question.
   *
   * Sending reads the picks off refs rather than off the render that fired it,
   * because Enter on the final question both chooses and sends: the `answers`
   * this closure captured predates that choice by one render, so sending it
   * would drop the very option the user just hit Enter on. The refs are written
   * by the same setters, so they are current within the event.
   */
  const advance = useCallback(() => {
    if (!last) {
      showStep(index + 1);
      return;
    }
    if (submitted.current) return;
    submitted.current = true;
    setSending(true);
    setError('');
    const selected = toAnswers(request.questions, pickedRef.current, notesRef.current);
    const reply = withPhoto(request, withActionNotes(selected, actionNotes.current), photoRef.current?.image);
    Promise.resolve().then(() => reply.length ? onAnswer(reply, choiceSource(selected)) : onSkip()).catch((e) => {
      submitted.current = false;
      setError('Could not send your answers. Try again. ' + String(e));
    }).finally(() => setSending(false));
  }, [index, last, onAnswer, onSkip, request, showStep]);

  /**
   * Advance, first running the picked option's action once: a folder picker,
   * adding a folder the agent found, or the repository list in place of the
   * options. A cancelled or failed action keeps the user on this question.
   */
  const goNext = useCallback((confirmAction = false) => {
    if (acting.current || submitted.current) return;
    const opt = actions && pendingAction(q, pickedRef.current[q.id] ?? [], actionNotes.current);
    if (!opt?.action) {
      advance();
      return;
    }
    // Enter on the card can choose an answer, but may not run an environment action.
    // Only the explicitly labeled button opts in, including keyboard activation of it.
    if (!confirmAction) {
      nextRef.current?.focus({ preventScroll: true });
      return;
    }
    if (opt.action.kind === 'connectRepo') {
      setRepoFor(q.id);
      return;
    }
    const action = opt.action;
    acting.current = true;
    setSending(true);
    setError('');
    actions!.run(action)
      .then((note) => {
        if (note === null) { setError('Nothing was added. Choose a folder, or pick another answer.'); return; }
        actionNotes.current = { ...actionNotes.current, [q.id]: { label: opt.label, note } };
        advance();
      })
      .catch((e) => setError(String(e).replace(/^Error:\s*/, '')))
      .finally(() => { acting.current = false; setSending(false); });
  }, [actions, advance, q]);

  const repoPicked = useCallback(async (repo: RemoteRepo) => {
    const opt = pendingAction(q, pickedRef.current[q.id] ?? [], {});
    const note = await actions!.addRepo(repo);
    actionNotes.current = { ...actionNotes.current, [q.id]: { label: opt?.label ?? '', note } };
    setRepoFor(null);
    advance();
  }, [actions, advance, q]);

  const skipCurrent = () => {
    if (photoReason) {
      readVersion.current++;
      setReadingPhoto(false);
      changePhoto(null);
    }
    pickedRef.current = { ...pickedRef.current, [q.id]: [] };
    notesRef.current = { ...notesRef.current, [q.id]: '' };
    setPicked(pickedRef.current);
    setNotes(notesRef.current);
    setOtherOpen((p) => ({ ...p, [q.id]: false }));
    goNext();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (submitted.current || acting.current || readingPhoto || repoFor === q.id) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
      // Typing an answer: Enter commits it, everything else is text.
      if (e.key === 'Enter') {
        e.preventDefault();
        goNext();
      }
      return;
    }
    // A tabbed-to button already turns Enter and Space into its own click;
    // handling them again here would toggle the pick twice.
    const onButton = target?.tagName === 'BUTTON';
    if (onButton && (e.key === 'Enter' || e.key === ' ')) {
      if (e.repeat && actionLabel && target === nextRef.current) e.preventDefault();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      setCursor((c) => (c + delta + rowCount) % rowCount);
      return;
    }
    if (/^[1-9]$/.test(e.key)) {
      const i = Number(e.key) - 1;
      if (i < q.options.length) {
        e.preventDefault();
        setCursor(i);
        toggle(q.options[i]!.label);
      }
      return;
    }
    if (e.key === ' ' && cursor < q.options.length) {
      e.preventDefault();
      toggle(q.options[cursor]!.label);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (cursor >= q.options.length) {
        setOtherOpen((p) => ({ ...p, [q.id]: true }));
        return;
      }
      // One pick answers a single-choice question outright, so Enter can both
      // choose and move on. Multi-select needs Enter to mean "done picking".
      if (!q.multiSelect && !chosen.includes(q.options[cursor]!.label)) toggle(q.options[cursor]!.label);
      goNext();
      return;
    }
    if (e.key === 'Backspace' && index > 0) {
      e.preventDefault();
      showStep(index - 1);
    }
  };

  return (
    <div
      ref={rootRef}
      className="question-card rounded-2xl p-3 outline-hidden"
      aria-busy={sending || undefined}
      data-question-tone={tone}
      style={tone === 'attention' ? { '--accent': 'var(--warning)', '--on-accent': '#201609' } as React.CSSProperties : undefined}
      role="group"
      aria-label="The agent is asking a question"
      tabIndex={0}
      onKeyDown={onKeyDown}
    >
      <div className="mb-2 flex items-center justify-between gap-2" data-question-navigation>
        <button type="button" data-question-back className="action-target grid place-items-center rounded-lg text-ink-soft hover:bg-surface-2 disabled:opacity-30"
          disabled={index === 0 || sending} onClick={() => showStep(index - 1)} aria-label="Previous question" title="Previous question">
          <ChevronIcon className="h-4 w-4 rotate-180" />
        </button>
        <span className="text-xs font-medium text-ink-soft" role="status" aria-live="polite">{index + 1} of {total}</span>
        <button type="button" data-question-skip className="btn btn-ghost px-2 py-1 text-xs" disabled={sending} onClick={skipCurrent}
          title="Skip this question; keep your other answers">Skip</button>
      </div>

      {/* Keyed on the question so each step animates in as its own thing rather
          than the text swapping underneath the same box. */}
      <div key={q.id} className="fade-in">
        <div className="mb-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="chip shrink-0 text-xs">{q.header}</span>
          <span className={`${compact ? 'text-xs' : tone === 'attention' ? 'text-sm font-semibold' : 'text-xs'} font-medium text-ink`}>{q.question}</span>
          <span className="text-2xs text-ink-soft">{q.multiSelect ? 'pick any' : 'pick one'}</span>
        </div>

        {offersFolder && <p className="mb-2 text-xs text-ink-soft">The agent is asking for a folder. You can skip this request.</p>}

        {repoFor === q.id && actions ? (
          <div className="flex max-h-72 min-h-0 flex-col" data-question-repos>
            <RepoBrowser onPick={repoPicked} onConnect={actions.connect} />
            <button type="button" className="btn btn-ghost mt-1 self-start px-2 py-1 text-xs" onClick={() => setRepoFor(null)}>Back to the options</button>
          </div>
        ) : (
        <div
          className="flex flex-col gap-1"
          role={q.multiSelect ? 'group' : 'radiogroup'}
          aria-label={q.question}
        >
          {q.options.map((o, i) => {
            const on = chosen.includes(o.label);
            const here = cursor === i;
            return (
              <button
                key={o.label}
                className="action-target flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors"
                disabled={sending}
                style={{
                  borderColor: on ? 'var(--accent)' : here ? 'color-mix(in srgb, var(--accent) 40%, var(--line))' : 'var(--line)',
                  background: on
                    ? 'color-mix(in srgb, var(--accent) 18%, var(--surface-2))'
                    : here
                      ? 'color-mix(in srgb, white 8%, var(--surface-2))'
                      : 'color-mix(in srgb, white 4%, var(--surface-2))',
                }}
                role={q.multiSelect ? 'checkbox' : 'radio'}
                aria-checked={on}
                onMouseEnter={() => setCursor(i)}
                onClick={() => {
                  setCursor(i);
                  toggle(o.label);
                }}
              >
                <Marker on={on} multi={!!q.multiSelect} />
                <span className="min-w-0 flex-1">
                  <span
                    className="block text-xs font-medium"
                    style={{ color: on ? 'var(--accent)' : 'var(--ink)' }}
                  >
                    {o.label}
                  </span>
                  {o.description && (
                    <span className="mt-0.5 block text-2xs leading-snug text-ink-soft">{o.description}</span>
                  )}
                </span>
                {!compact && <span className="mt-0.5 shrink-0 text-2xs text-ink-soft">{i + 1}</span>}
              </button>
            );
          })}

          {!otherShown ? (
            <button
              className="action-target flex w-full items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-left text-xs text-ink-soft transition-colors hover:text-ink"
              disabled={sending}
              style={{
                borderColor: cursor >= q.options.length ? 'color-mix(in srgb, var(--accent) 40%, var(--line))' : 'var(--line)',
                background: cursor >= q.options.length ? 'color-mix(in srgb, white 8%, var(--surface-2))' : 'color-mix(in srgb, white 4%, var(--surface-2))',
              }}
              onMouseEnter={() => setCursor(q.options.length)}
              onClick={() => setOtherOpen((p) => ({ ...p, [q.id]: true }))}
            >
              <Marker on={false} multi={!!q.multiSelect} />
              {ASK_OTHER_LABEL}
            </button>
          ) : (
            <input
              className="input action-target mt-0.5 py-1 text-xs"
              disabled={sending}
              autoFocus
              placeholder={`${ASK_OTHER_LABEL} — type it here`}
              aria-label={ASK_OTHER_LABEL}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          )}
        </div>
        )}
      </div>

      {photoReason && (
        <div className="mt-2 rounded-lg border border-line p-2" data-question-photo>
          <p className="text-xs text-ink-soft [overflow-wrap:anywhere]">Optional: {photoReason}</p>
          <input ref={fileInput} type="file" accept="image/png,image/jpeg" hidden onChange={(e) => {
            readPhoto(e.currentTarget.files?.[0]);
            e.currentTarget.value = '';
          }} />
          <div className="mt-1 flex flex-wrap items-center gap-2">
            {photo ? <>
              <img src={photo.image} alt="Selected photo preview" className="h-8 w-8 rounded object-cover" />
              <span className="min-w-0 max-w-full truncate text-xs text-ink-soft">{photo.name}</span>
              <button type="button" className="btn btn-ghost px-2 text-xs" disabled={sending || readingPhoto}
                onClick={() => changePhoto(null)}>Remove photo</button>
            </> : <button type="button" className="btn btn-outline px-2 text-xs" disabled={sending || readingPhoto}
              onClick={() => fileInput.current?.click()}>{readingPhoto ? 'Reading photo…' : 'Attach photo'}</button>}
          </div>
        </div>
      )}

      {error && <p className="mt-2 text-xs text-danger" role="alert">{error}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" ref={nextRef} data-question-next
          className="btn btn-primary ml-auto px-3 py-1 text-xs disabled:opacity-40"
          disabled={(!hasAnswer && !photoReason) || sending || readingPhoto || repoFor === q.id} onClick={() => goNext(!!actionLabel)}
          title={last && !complete ? 'Skipped questions are sent as unanswered' : undefined}>
          {sending ? 'Sending…' : actionLabel ?? (last ? (photo ? 'Send answers with photo' : photoReason ? 'Send without photo' : 'Send answers') : photoReason && !photo ? 'Next without photo' : 'Next')}
        </button>
      </div>
    </div>
  );
}

/** Keep the photo with the first question, including photo-only answers. */
function withPhoto(request: AskRequest, answers: AskAnswer[], image?: string): AskAnswer[] {
  const first = request.questions[0]?.id;
  if (!first || !request.photoReason || !image) return answers;
  if (!answers.some(a => a.questionId === first)) return [{ questionId: first, labels: [], image }, ...answers];
  return answers.map(a => a.questionId === first ? { ...a, image } : a);
}

/**
 * One option turned on or off, against the response type.
 *
 * Checkboxes accumulate; radios replace, and re-picking the option already on
 * clears it, so a single-select question can be put back to unanswered without
 * a "none of these" option nobody wrote.
 */
export function togglePick(current: readonly string[], label: string, multi: boolean): string[] {
  if (!multi) return current.includes(label) ? [] : [label];
  return current.includes(label) ? current.filter((l) => l !== label) : [...current, label];
}

/**
 * The two answer stores read back as the answers the agent gets.
 *
 * A question with neither a pick nor typed text is left out entirely rather
 * than sent as an empty answer, because `formatAskAnswers` reports a missing
 * entry as "(not answered)" and an empty one would read the same while making
 * `isAskComplete` say the card was finished.
 */
export function toAnswers(
  questions: readonly AskQuestion[],
  picked: Record<string, string[]>,
  notes: Record<string, string>,
): AskAnswer[] {
  return questions
    .map((item) => ({
      questionId: item.id,
      labels: picked[item.id] ?? [],
      note: notes[item.id]?.trim() || undefined,
    }))
    .filter((a) => a.labels.length > 0 || !!a.note);
}

/** The picked option whose action has not run yet for this question, if any. */
export function pendingAction(
  q: AskQuestion,
  chosen: readonly string[],
  done: Record<string, { label: string }>,
): AskOption | undefined {
  const opt = q.options.find((o) => o.action && chosen.includes(o.label));
  return opt && done[q.id]?.label !== opt.label ? opt : undefined;
}

/** Each answer with what its option's action did appended to its note. */
export function withActionNotes(answers: AskAnswer[], notes: Record<string, { label: string; note: string }>): AskAnswer[] {
  return answers.map((a) => {
    const done = notes[a.questionId];
    if (!done?.note || !a.labels.includes(done.label)) return a;
    return { ...a, note: [a.note, done.note].filter(Boolean).join(' ') };
  });
}

/** The radio dot or checkbox tick, so the shape says whether picks are exclusive. */
function Marker({ on, multi }: { on: boolean; multi: boolean }) {
  return (
    <span
      className={`mt-0.5 grid h-3.5 w-3.5 shrink-0 place-items-center border ${multi ? 'rounded-[4px]' : 'rounded-full'}`}
      style={{
        borderColor: on ? 'var(--accent)' : 'var(--ink-faint)',
        background: on ? 'var(--accent)' : 'transparent',
      }}
      aria-hidden
    >
      {on &&
        (multi ? (
          <svg viewBox="0 0 24 24" className="h-2.5 w-2.5" fill="none" stroke="#fff" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 6 9 17l-5-5" />
          </svg>
        ) : (
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: '#fff' }} />
        ))}
    </span>
  );
}
