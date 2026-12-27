import React, { useEffect, useRef, useState } from 'react';
import type { SecureRunCard as Card, SecureRunField, SecureRunKey, SecureRunState, SecureRunView } from '@nekko-agent/shared';
import {
  cardKey, commandParts, fileNote, filled, fromFileName, MAX_VALUE_BYTES, outcomeMessage, outputMessage, readDraft, saveDraft, textOnly, toBase64, toSend,
  type Draft,
} from '../secureRun.js';
import { useAwayChat } from '../chatPlace.js';
import { windowChrome } from '../chrome.js';
import { useStore } from '../store.js';
import { openSettingsGroup } from '../settingsIndex.js';
import { CheckIcon, CloseIcon, DownloadIcon, ExternalIcon } from '../icons.js';
import { GfGlobeIcon, GfLockIcon, GfTerminalIcon } from '../gentleface-icons.js';
import { ChatCodeRun, type ChatCodeRunTarget } from './ChatCodeRun.js';
import { ReplyChoicesChat, ReplyChoicesMessage } from './ReplyChoices.js';
import { SecretInput } from './SecretInput.js';
import { StatusDot } from './primitives/index.js';

const POLL_MS = 400;
/** How often a card waiting for a key looks at Hypergate again. */
const KEYS_MS = 3000;
const trashName = () => (windowChrome?.platform === 'win32' ? 'Recycle Bin' : 'Trash');
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * A reply's ```` ```secure-run ```` block: the person fills in what the agent
 * must not see, checks the command and clicks Run; the engine runs it and the
 * agent hears one line. Where nothing can run (a sandbox chat, a read-only or
 * archived one, a reply still being saved) the block stays code (`code`).
 */
export function SecureRunCard({ body, code }: { body: string; code: React.ReactNode }) {
  const target = React.useContext(ChatCodeRun);
  const send = React.useContext(ReplyChoicesChat)?.send;
  const messageId = React.useContext(ReplyChoicesMessage);
  const away = useAwayChat(target?.sessionId);
  if (!target || !send || !messageId) return <>{code}</>;
  if (away) return <>{code}<p className="mt-1 text-xs text-ink-soft" data-secure-run="away">Fill this in on the computer this chat runs on.</p></>;
  return <LiveCard key={`${target.sessionId}:${messageId}`} target={target} messageId={messageId} body={body} code={code} send={send} />;
}

function LiveCard({ target, messageId, body, code, send }: { target: ChatCodeRunTarget; messageId: string; body: string; code: React.ReactNode; send: (text: string) => void }) {
  const { sessionId } = target;
  const key = cardKey(sessionId, messageId, body);
  const [view, setView] = useState<SecureRunView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sendRef = useRef(send);
  sendRef.current = send;

  useEffect(() => {
    let live = true;
    window.nekko.secureRunCard(sessionId, messageId, body)
      .then((v) => { if (live) setView(v); })
      .catch((e) => { if (live) setView({ refused: message(e) }); });
    return () => { live = false; };
  }, [sessionId, messageId, body]);

  const card = view && 'card' in view ? view.card : null;
  const run = view && 'card' in view ? view.run : null;
  const status = run?.status;
  const title = card?.title;
  const setRun = (next: SecureRunState) => setView((v) => (v && 'card' in v ? { ...v, run: next } : v));

  // A block the agent got wrong. The engine may be telling it already, so the
  // button waits for a second look that still finds nothing said.
  const fix = view && 'refused' in view ? view.fix : null;
  const [askFix, setAskFix] = useState(false);
  useEffect(() => {
    if (!fix) return;
    let live = true;
    const t = setInterval(() => {
      if (document.hidden) return;
      window.nekko.secureRunCard(sessionId, messageId, body)
        .then((v) => { if (live) { setView(v); setAskFix('refused' in v && !!v.fix); } })
        .catch(() => {});
    }, KEYS_MS);
    return () => { live = false; clearInterval(t); };
  }, [fix, sessionId, messageId, body]);

  const saving = !!run?.saving;
  const waiting = (status === 'open' || status === 'failed') && !!view && 'card' in view && !!view.keys?.some((k) => k.state !== 'ready');

  // The person answers in Hypergate, so look there until every key is ready.
  useEffect(() => {
    if (!waiting) return;
    let live = true;
    const t = setInterval(() => {
      if (document.hidden) return;
      window.nekko.secureRunCard(sessionId, messageId, body)
        .then((v) => { if (live && 'card' in v) setView((old) => (old && 'card' in old ? { ...old, keys: v.keys, canSave: v.canSave } : old)); })
        .catch(() => {});
    }, KEYS_MS);
    return () => { live = false; clearInterval(t); };
  }, [waiting, sessionId, messageId, body]);

  // The run belongs to the engine: a card that was scrolled away finds it again here.
  useEffect(() => {
    if (status !== 'running' && !saving) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = () => {
      timer = setTimeout(() => {
        window.nekko.secureRunState(sessionId, messageId, body)
          .then((next) => { if (live) { setRun(next); if (next.status === 'running' || next.saving) poll(); } })
          .catch(() => { if (live) poll(); });
      }, POLL_MS);
    };
    poll();
    return () => { live = false; clearTimeout(timer); };
  }, [status, saving, sessionId, messageId, body]);

  // It worked, or was stopped: tell the agent, once however many windows show the card.
  useEffect(() => {
    if (!title || (status !== 'worked' && status !== 'stopped')) return;
    window.nekko.secureRunEnd(sessionId, messageId, body, 'tell')
      .then((mine) => { if (mine) sendRef.current(outcomeMessage(title, { status })); })
      .catch(() => {});
  }, [status, title, sessionId, messageId, body]);

  if (!view) return <div className="secure-run text-sm text-ink-soft" data-secure-run="loading">{body.trim().split('\n', 1)[0]}</div>;
  if (!card || !run) {
    const refused = 'refused' in view ? view.refused : '';
    return (
      <>
        {code}
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-soft" data-secure-run="refused">
          <span className="min-w-0 wrap-break-word">{refused}</span>
          {fix && askFix && <button type="button" className="btn btn-ghost text-xs" onClick={() => { setView({ refused }); send(fix); }} data-secure-run-fix title="Tell the agent why this can't run">Ask for a fix</button>}
        </div>
      </>
    );
  }

  const start = async (values: Record<string, Draft>, save: string[]) => {
    setError(null);
    try {
      const next = await window.nekko.secureRun(sessionId, messageId, body, toSend(values), save);
      // The engine has them now: this window keeps only what may be seen.
      saveDraft(key, textOnly(values, card.fields));
      setRun(next);
    } catch (e) {
      setError(message(e));
    }
  };
  const end = async (how: 'stop' | 'skip') => {
    setError(null);
    try {
      const done = await window.nekko.secureRunEnd(sessionId, messageId, body, how);
      if (how !== 'skip' || !done) return;
      saveDraft(key, {});
      // Giving up on a command that failed tells the agent that, not that it was skipped.
      send(outcomeMessage(card.title, run));
      setRun({ status: 'skipped' });
    } catch (e) {
      setError(message(e));
    }
  };

  // Asking happens here; the answer is the person's, in Hypergate.
  const getKey = async (key: SecureRunKey) => {
    setError(null);
    try {
      if (key.state === 'unpaired') return openSettingsGroup('connectors');
      if (key.state === 'stopped') { await window.nekko.startHypergate(); return; }
      const at = await window.nekko.secureRunKey(sessionId, messageId, body, key.use);
      if (at) useStore.getState().openHypergatePane(at);
    } catch (e) {
      setError(message(e));
    }
  };

  const trash = async (field: string) => {
    setError(null);
    try {
      setRun(await window.nekko.secureRunTrash(sessionId, messageId, body, field));
    } catch (e) {
      setError(message(e));
    }
  };

  if (status === 'running') return <Running card={card} run={run} onStop={() => void end('stop')} />;
  if (status === 'worked' || status === 'stopped' || status === 'skipped') return <Ended card={card} run={run} error={error} onTrash={trash} />;
  return <Form key={status} card={card} run={run} keys={('card' in view && view.keys) || []} canSave={('card' in view && view.canSave) || []} onKey={getKey} draftKey={key} error={error} onRun={start} onSkip={() => void end('skip')} onShare={target.share && (() => target.share!(outputMessage(card.title, run)))} />;
}

function Head({ icon, title, children }: { icon: React.ReactNode; title: string; children?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <span data-icon-hover className="mt-0.5 shrink-0 text-ink-soft">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="font-medium text-ink wrap-break-word" dir="auto">{title}</div>
        {children && <div className="mt-1 text-xs text-ink-soft">{children}</div>}
      </div>
    </div>
  );
}

/** The whole command and its input, always: a part out of sight could send a key somewhere the person did not see. */
function Command({ card }: { card: Card }) {
  const show = (text: string) => commandParts(text, card.fields).map((p, i) => 'text' in p
    ? <React.Fragment key={i}>{p.text}</React.Fragment>
    : <span key={i} className="secure-run-blank">{p.path ? `file with ${p.field.name}` : p.field.name}</span>);
  return (
    <div className="secure-run-command" data-secure-run-command>
      {show(card.command)}
      {card.input !== undefined && <>{'\n'}<span className="text-ink-faint">Sent to it as input:</span>{'\n'}{show(card.input)}</>}
      {card.env.length > 0 && <>{'\n'}<span className="text-ink-faint">Set for it as {card.env.length === 1 ? 'an environment variable' : 'environment variables'}:</span>{'\n'}{card.env.map((n, i) => <React.Fragment key={n}>{i > 0 && ' '}<span className="secure-run-blank">{n}</span></React.Fragment>)}</>}
    </div>
  );
}

function Running({ card, run, onStop }: { card: Card; run: SecureRunState; onStop: () => void }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const seconds = Math.max(0, Math.round((now - (run.startedAt ?? now)) / 1000));
  return (
    <div className="secure-run fade-in" data-secure-run="running" role="group" aria-label={card.title}>
      <Head icon={<GfTerminalIcon className="h-4 w-4" />} title={card.title}><span role="status">Running {card.program}</span>, {seconds} s</Head>
      <div className="secure-run-bar" aria-hidden />
      <Command card={card} />
      <div className="mt-4 flex justify-end"><button type="button" className="btn" onClick={onStop} data-secure-run-stop>Stop</button></div>
    </div>
  );
}

function Ended({ card, run, error, onTrash }: { card: Card; run: SecureRunState; error: string | null; onTrash: (field: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [moving, setMoving] = useState<string | null>(null);
  const trash = async (field: string) => { setMoving(field); try { await onTrash(field); } finally { setMoving(null); } };
  const worked = run.status === 'worked';
  const took = run.startedAt && run.endedAt ? Math.max(1, Math.round((run.endedAt - run.startedAt) / 1000)) : null;
  return (
    <div className="secure-run fade-in" data-secure-run={run.status} role="group" aria-label={card.title}>
      <div className="flex items-start gap-2">
        <span className="mt-0.5 shrink-0" style={{ color: worked ? 'var(--success)' : 'var(--ink-faint)' }}>{worked ? <CheckIcon className="h-4 w-4" /> : <CloseIcon className="h-4 w-4" />}</span>
        <div className="min-w-0 flex-1">
          <div className="font-medium text-ink wrap-break-word" dir="auto">{card.title}</div>
          <div className="mt-1 text-xs text-ink-soft" role="status">
            {worked ? `It worked${took ? ` in ${took} s` : ''}. The values were forgotten.` : run.status === 'stopped' ? 'Stopped. The values were forgotten.' : 'Skipped.'}
          </div>
        </div>
        {run.output && <button type="button" className="btn btn-ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-secure-run-output-toggle>{open ? 'Hide output' : 'Show output'}</button>}
      </div>
      {run.saving && <p role="status" className="mt-2 text-xs text-ink-soft">Saving to Hypergate. It may ask for you.</p>}
      {run.saved?.map((s) => (
        <p key={s.label} role={s.error ? 'alert' : 'status'} className={`mt-2 text-xs ${s.error ? 'text-(--danger-text)' : 'text-ink-soft'}`} data-secure-run-saved>
          {s.error ? `${s.label} was not saved to Hypergate. ${s.error}` : `${s.label} was saved to Hypergate.`}
        </p>
      ))}
      {run.files?.map((f) => (
        <div key={f.field} className="secure-run-key" data-secure-run-trash={f.trashed ? 'done' : 'offer'}>
          <span className="min-w-0 flex-1 wrap-break-word" role="status">{f.trashed ? `${f.fileName} is in the ${trashName()}.` : f.error ? `${f.fileName} was not moved. ${f.error}` : `${f.fileName} is still on this computer.`}</span>
          {!f.trashed && <button type="button" className="btn" disabled={moving !== null} onClick={() => void trash(f.field)}>Move to {trashName()}</button>}
        </div>
      ))}
      {error && <p role="alert" className="mt-2 text-xs text-(--danger-text)">{error}</p>}
      {open && run.output && <Output text={run.output} />}
    </div>
  );
}

function Output({ text }: { text: string }) {
  return <pre className="secure-run-output fade-in" tabIndex={0} role="region" aria-label="Command output" data-secure-run-output>{text}</pre>;
}

/** What a `use` line says, and the button that moves it on. */
const KEY_WORDS: Record<SecureRunKey['state'], { says: (name: string) => string; button?: string }> = {
  ready: { says: (n) => `Uses ${n} from Hypergate` },
  ask: { says: (n) => `Needs ${n} from Hypergate`, button: 'Allow' },
  missing: { says: (n) => `Hypergate doesn't have a key for ${n}`, button: 'Add it' },
  several: { says: (n) => `Hypergate has several keys for ${n}. Allow one of them for Nekko Agent`, button: 'Choose' },
  stopped: { says: (n) => `Needs ${n} from Hypergate, which isn't running`, button: 'Start Hypergate' },
  unpaired: { says: (n) => `Needs ${n} from Hypergate, which isn't connected`, button: 'Connect' },
};

function KeyRow({ held, disabled, onGet }: { held: SecureRunKey; disabled: boolean; onGet: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const { says, button } = KEY_WORDS[held.state];
  const get = async () => { setBusy(true); try { await onGet(); } finally { setBusy(false); } };
  return (
    <div className="secure-run-key" data-secure-run-key={held.state}>
      <StatusDot tone={held.state === 'ready' ? 'success' : 'warning'} size={6} />
      <span className="min-w-0 flex-1 wrap-break-word" role="status">{says(held.name)}</span>
      {button && <button type="button" className="btn" disabled={disabled || busy} onClick={() => void get()}>{button}</button>}
    </div>
  );
}

function Form({ card, run, keys, canSave, draftKey, error, onRun, onKey, onSkip, onShare }: {
  card: Card; run: SecureRunState; keys: SecureRunKey[]; canSave: string[]; draftKey: string; error: string | null;
  onRun: (values: Record<string, Draft>, save: string[]) => Promise<void>; onKey: (key: SecureRunKey) => Promise<void>; onSkip: () => void; onShare?: () => void;
}) {
  const [values, setValues] = useState<Record<string, Draft>>(() => readDraft(draftKey));
  const [fieldError, setFieldError] = useState<{ name: string; text: string } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [save, setSave] = useState<string[]>([]);
  const failed = run.status === 'failed';
  const kept = run.kept ?? {};
  const files = card.fields.filter((f) => f.kind === 'file');
  const missing = card.fields.filter((f) => !filled(values[f.name]) && !kept[f.name]);
  const blocked = keys.filter((k) => k.state !== 'ready');
  const keyWord = keys.length > 1 ? 'keys' : 'key';
  const outputEnd = (run.output ?? '').split('\n').slice(-6).join('\n');

  const change = (next: Record<string, Draft>) => { setValues(next); saveDraft(draftKey, next); setFieldError(null); };
  const set = (name: string, draft: Draft | null) => {
    const next = { ...values };
    if (draft) next[name] = draft; else delete next[name];
    change(next);
  };
  const setFile = (field: SecureRunField, name: string, bytes: Uint8Array, path?: string) => {
    if (!bytes.length) return setFieldError({ name: field.name, text: 'That file is empty.' });
    if (bytes.length > MAX_VALUE_BYTES) return setFieldError({ name: field.name, text: `That file is larger than ${MAX_VALUE_BYTES / 1024} KB.` });
    const next = { ...values, [field.name]: { file: { name, base64: toBase64(bytes), note: fileNote(bytes), path } } };
    for (const f of card.fields) {
      const found = f.from?.field === field.name ? fromFileName(f.from.pattern, name) : undefined;
      if (found) next[f.name] = { text: found };
    }
    change(next);
  };
  const take = async (field: SecureRunField, file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_VALUE_BYTES) return setFieldError({ name: field.name, text: `That file is larger than ${MAX_VALUE_BYTES / 1024} KB.` });
    try {
      setFile(field, file.name, new Uint8Array(await file.arrayBuffer()), window.nekko.pathForFile(file) || undefined);
    } catch {
      setFieldError({ name: field.name, text: 'That file could not be read.' });
    }
  };
  // The field a file dropped on `el` goes to: the one under it, or the only one there is.
  const dropField = (el: EventTarget) => {
    const name = (el as HTMLElement).closest<HTMLElement>('[data-secure-run-file]')?.dataset.secureRunFile;
    return files.find((f) => f.name === name) ?? (files.length === 1 ? files[0] : undefined);
  };
  // The whole card takes the drop, even where no field does: the chat behind it would attach the key to the message.
  const drag = {
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
      const field = busy ? undefined : dropField(e.target);
      e.dataTransfer.dropEffect = field ? 'copy' : 'none';
      setOver(field?.name ?? null);
    },
    onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setOver(null);
      const field = busy ? undefined : dropField(e.target);
      if (field) void take(field, e.dataTransfer.files[0]);
    },
  };
  const submit = async () => {
    if (busy || missing.length || blocked.length) return;
    setBusy(true);
    try { await onRun(values, save.filter((n) => canSave.includes(n))); } finally { setBusy(false); }
  };

  return (
    <form className="secure-run secure-run-asks fade-in" data-secure-run={run.status} aria-label={card.title} aria-busy={busy || undefined} onSubmit={(e) => { e.preventDefault(); void submit(); }} {...drag}>
      {failed ? (
        <>
          <div className="flex items-start gap-2 font-medium text-(--danger-text)" role="alert"><CloseIcon className="mt-0.5 h-4 w-4 shrink-0" />{typeof run.exitCode === 'number' ? `${card.program} stopped with an error (exit code ${run.exitCode})` : `${card.program} didn't finish`}</div>
          <Output text={outputEnd || 'It gave no output.'} />
        </>
      ) : (
        <Head icon={<GfLockIcon className="h-4 w-4" />} title={card.title}>Runs {card.program} once on this computer with {card.fields.length ? 'what you enter' : `your ${keyWord} from Hypergate`}.</Head>
      )}
      {keys.map((k) => <KeyRow key={k.use} held={k} disabled={busy} onGet={() => onKey(k)} />)}
      {card.fields.map((f) => (
        <Field key={f.name} field={f} save={canSave.includes(f.name) ? save.includes(f.name) : undefined}
          onSave={(on) => setSave((s) => (on ? [...s, f.name] : s.filter((n) => n !== f.name)))} draft={values[f.name]} kept={kept[f.name]} over={over === f.name} disabled={busy}
          error={fieldError?.name === f.name ? fieldError.text : undefined}
          onText={(text) => set(f.name, text ? { text } : null)} onFile={(file) => void take(f, file)} onClear={() => set(f.name, null)}
          onPasteFile={(text) => setFile(f, 'Pasted key', new TextEncoder().encode(text))} onError={(text) => setFieldError({ name: f.name, text })} />
      ))}
      {card.host && <div className="mt-4 flex items-center gap-2 text-xs text-(--warning-text)" data-secure-run-host><GfGlobeIcon className="h-4 w-4 shrink-0" />Sends what you enter to {card.host}</div>}
      <Command card={card} />
      {error && <p role="alert" className="mt-2 text-xs text-(--danger-text)">{error}</p>}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 basis-48 text-xs text-ink-soft">{!card.fields.length ? `The agent never sees the ${keyWord}.` : failed ? 'What you entered is kept for 15 minutes.' : 'The agent never sees what you enter here.'}</span>
        <div className="ml-auto flex flex-wrap justify-end gap-2">
          <button type="button" className="btn btn-ghost" onClick={onSkip} disabled={busy} data-secure-run-skip>Skip</button>
          {failed && onShare && <button type="button" className="btn" onClick={onShare} data-secure-run-share title="Put this in your message, so you can read it before the agent does">Share output</button>}
          <button type="submit" className="btn btn-primary" disabled={busy || missing.length > 0 || blocked.length > 0} data-secure-run-go title={missing.length ? `Fill in ${missing.map((f) => f.label).join(', ')}` : blocked.length ? `Needs ${blocked.map((k) => k.name).join(', ')}` : undefined}>{failed ? 'Try again' : 'Run'}</button>
        </div>
      </div>
    </form>
  );
}

function Field({ field, draft, kept, over, disabled, error, save, onSave, onText, onFile, onClear, onPasteFile, onError }: {
  field: SecureRunField; draft?: Draft; kept?: { fileName?: string | null }; over: boolean; disabled: boolean; error?: string;
  /** Undefined where Hypergate can't keep this one. */
  save?: boolean; onSave: (on: boolean) => void;
  onText: (text: string) => void; onFile: (file: File | undefined) => void; onClear: () => void; onPasteFile: (text: string) => void; onError: (text: string) => void;
}) {
  const id = React.useId();
  const picker = useRef<HTMLInputElement>(null);
  const [shown, setShown] = useState(false);
  const paste = async (into: (text: string) => void) => {
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) into(text);
    } catch {
      onError('Press Ctrl+V (⌘V on a Mac) to paste.');
    }
  };
  const held = draft?.file ?? (!draft && kept && field.kind === 'file' ? { name: kept.fileName || 'Your file', note: 'kept' } : undefined);
  return (
    <div className="secure-run-field">
      <label htmlFor={field.kind === 'text' ? id : undefined} className="font-medium text-ink wrap-break-word" dir="auto">{field.label}</label>
      <div className="min-w-0">
        {field.kind === 'file' ? (
          <div className="secure-run-drop" data-secure-run-file={field.name} data-over={over || undefined} data-held={held ? '' : undefined} tabIndex={-1}
            onPaste={(e) => { const text = e.clipboardData.getData('text'); if (e.clipboardData.files.length) { e.preventDefault(); onFile(e.clipboardData.files[0]); } else if (text.trim()) { e.preventDefault(); onPasteFile(text); } }}>
            <input ref={picker} type="file" hidden disabled={disabled} aria-label={field.label} onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
            {over ? <><DownloadIcon className="h-4 w-4 shrink-0" />Drop to use this file</> : held ? (
              <>
                <GfLockIcon className="h-4 w-4 shrink-0" />
                <span className="min-w-0 truncate text-ink" title={held.name}>{held.name}</span>
                <span className="shrink-0 text-xs">{held.note}</span>
                <button type="button" className="btn btn-ghost ml-auto" disabled={disabled} onClick={() => (draft?.file ? onClear() : picker.current?.click())}>{draft?.file ? 'Remove' : 'Replace'}</button>
              </>
            ) : (
              <>
                <DownloadIcon className="h-4 w-4 shrink-0" />Drop the file
                <span className="ml-auto flex gap-1">
                  <button type="button" className="btn" disabled={disabled} onClick={() => picker.current?.click()} data-secure-run-choose>Choose file</button>
                  <button type="button" className="btn btn-ghost" disabled={disabled} onClick={() => void paste(onPasteFile)}>Paste</button>
                </span>
              </>
            )}
          </div>
        ) : field.kind === 'secret' ? (
          <div className="flex flex-wrap items-center gap-2">
            <SecretInput value={draft?.text ?? ''} onChange={onText} onPasted={() => setShown(false)} shown={shown} label={field.label} disabled={disabled} placeholder={kept ? 'Kept. Type to replace it' : 'Paste or type it'} />
            <button type="button" className="btn btn-ghost" disabled={disabled} onClick={() => void paste((t) => { setShown(false); onText(t.trim()); })}>Paste</button>
            <button type="button" className="btn btn-ghost" disabled={disabled || !draft?.text} aria-pressed={shown} onClick={() => setShown((s) => !s)}>{shown ? 'Hide' : 'Show'}</button>
          </div>
        ) : (
          <input id={id} type="text" className="quiet-field font-mono" value={draft?.text ?? ''} onChange={(e) => onText(e.target.value)} placeholder={kept ? 'Kept. Type to replace it' : undefined} disabled={disabled} autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} data-secure-run-text={field.name} />
        )}
        {save !== undefined && (
          <label className="mt-2 flex items-center gap-2 text-xs text-ink-soft">
            <input type="checkbox" checked={save} disabled={disabled} onChange={(e) => onSave(e.target.checked)} data-secure-run-save={field.name} />
            Save to Hypergate if it works
          </label>
        )}
        {field.link && <a href={field.link} target="_blank" rel="noreferrer" title={field.link} className="mt-1 inline-flex items-center gap-1 text-xs text-accent">Get it at {new URL(field.link).host}<ExternalIcon className="h-3 w-3" /></a>}
        {error && <p role="alert" className="mt-1 text-xs text-(--danger-text)">{error}</p>}
      </div>
    </div>
  );
}
