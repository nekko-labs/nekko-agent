import type { PendingInput, PrInfo, Session, SessionSummary } from '@nekko-agent/shared';
import { LANE_META, VOICE_LIMITS, sessionLane, type Interpret, type InterpretLanguage, type VoiceCommand } from '@nekko-agent/shared';
import { searchChats } from './views/chatFinder.js';
import { useStore } from './store.js';
import { describeRun, getLiveRun } from './liveRuns.js';
import { displaysBridge } from './displays.js';
import { runPrAction } from './components/PrCard.js';
import { applyVoiceEdit, commandPhrase, spellNekko, splitVoiceSegments, splitWakeTail, type VoiceEdit, type VoiceIntent } from './voiceCommands.js';
import { startVoiceCapture } from './voiceCapture.js';
import { createSegmentQueue } from './voiceSegments.js';
import { loadDraft, saveDraft } from './composerDrafts.js';
import { translate } from './i18n.js';

/** What "Nekko, ship it" does for a chat. */
export function shipAction(input: { prs: PrInfo[]; running: boolean; pending?: PendingInput }): 'merge' | 'go-ahead' | 'ask' | 'still-working' | 'nothing' {
  const open = input.prs.some(p => p.state === 'open');
  const question = !!input.pending?.question;
  if (open) return question ? 'ask' : 'merge';
  if (question) return 'go-ahead';
  if (input.running) return 'still-working';
  // A chat whose PRs are all merged or closed already shipped.
  return input.prs.length ? 'nothing' : 'go-ahead';
}

/** "Open the one about X": one match opens, otherwise up to three to choose from. */
export function pickChat(sessions: SessionSummary[], query: string): { open: string } | { choose: SessionSummary[] } {
  const { hits } = searchChats(sessions.filter(s => !s.archivedAt), query, { scope: 'chats', limit: 3 });
  return hits.length === 1 ? { open: hits[0].session.id } : { choose: hits.map(h => h.session) };
}

/** "Nekko, how's it going": the lane, then the current step or "Watching PR". */
export function statusLine(input: { title: string; running: boolean; pending?: PendingInput; stalled?: boolean; step: string; watchingPr: boolean }): string {
  const { lane } = sessionLane({ running: input.running, pending: input.pending, stalled: input.stalled ?? false });
  const detail = input.step || (input.watchingPr ? 'Watching PR' : '');
  return `${input.title}: ${LANE_META[lane].title}${detail ? ', ' + detail : ''}`;
}

/**
 * The composer a voice segment lands in. `sentence` starts the text as its own
 * sentence; `onErase` and `onEdit` say whether anything changed and `onSend` whether it sent.
 */
export interface VoiceTarget { sessionId: string; onText(text: string, sentence?: boolean): void; onErase(): boolean; onEdit(edit: VoiceEdit): boolean; onClear(): void; onSend(): Promise<boolean>;
  /** What "this" is in "add a command for this": the draft, else the last message sent. */
  lastWords?(): string;
  /** The two languages this chat translates between, so speech is heard in either. */
  interpret?: Interpret | null;
  /** The chat as saved after a voice command changed one of its options. */
  onSession?(session: Session): void }

/**
 * The composer side of voice: tracks the last dictated piece so "erase that"
 * removes exactly it, and sends a snapshot so words dictated after "send it"
 * start the next draft instead of riding along. A refused send (no model, an
 * unconfigured sandbox) puts the text back; `sent` runs only after a real send,
 * so attachments are cleared only then. `send` calls `admitted` once the turn
 * has begun: the host's send settles only when the turn ends, and voice must not
 * wait that long. A failure after admission is the chat's own error, not a refusal.
 */
export function voiceComposer(draft: { get(): string; set(text: string): void; send(text: string, admitted: () => void): Promise<unknown>; sent(): void; lastSent?(): string }): Omit<VoiceTarget, 'sessionId'> {
  let last = '';
  /** The draft around the last spoken edit, erase or clear, so "put it back" undoes exactly it and nothing typed since. */
  let edited: { before: string; after: string } | null = null;
  return {
    onText(text, sentence) {
      const current = sentence ? draft.get().trimEnd() : draft.get();
      last = (sentence && current && !/[.!?]$/.test(current) ? '.' : '') + (current && !/\s$/.test(current) ? ' ' : '') + text;
      draft.set(current + last);
    },
    onErase() {
      const current = draft.get();
      const removed = !!last && current.endsWith(last);
      if (removed) {
        edited = { before: current, after: current.slice(0, -last.length) };
        draft.set(edited.after);
      }
      last = '';
      return removed;
    },
    onEdit(edit) {
      const before = draft.get();
      if (edit.op === 'restore') {
        if (edited?.after !== before) return false;
        draft.set(edited.before);
        edited = null;
        return true;
      }
      const after = applyVoiceEdit(before, edit);
      if (after === null) return false;
      last = '';
      edited = { before, after };
      draft.set(after);
      return true;
    },
    lastWords: () => draft.get().trim() || draft.lastSent?.() || '',
    onClear() { last = ''; edited = { before: draft.get(), after: '' }; draft.set(''); },
    async onSend() {
      const text = draft.get();
      if (!text.trim()) return false;
      last = ''; draft.set('');
      const ok = await new Promise<boolean>(resolve => {
        draft.send(text, () => resolve(true)).then(r => resolve(r !== false), () => resolve(false));
      });
      if (ok) { draft.sent(); return true; }
      const now = draft.get();
      draft.set(now ? `${text} ${now}` : text);
      return false;
    },
  };
}

/** A command waiting on "Nekko, yes" / "no" or a tap, or a list waiting on "Nekko, the first one" or a tap. */
export type VoicePending = { kind: 'confirm'; message: string; run: () => Promise<void> } | { kind: 'choose'; message: string; options: Array<{ label: string; run: () => Promise<void> | void }> }
  /** The next words said are the answer, not dictation. */
  | { kind: 'ask'; message: string; answer: (said: string) => VoicePending };

const SAY_YES = "Say 'Nekko, yes' or tap Confirm.";
const GO_AHEAD = 'Go ahead and build it.';
const prLabel = (pr: PrInfo) => `${pr.owner}/${pr.repo}#${pr.number}`;
/** Commands about one chat: they act only on the focused chat, never on a fallback. */
const CHAT_COMMANDS = new Set<VoiceIntent['kind']>(['erase', 'edit', 'clear', 'send', 'ship', 'status', 'archive-session', 'add-command', 'custom', 'translate', 'stop-translating']);
const goLabel = (t: Extract<VoiceIntent, { kind: 'go' }>['target']) => 'n' in t ? `${t.kind} ${t.n}` : `the ${t.step > 0 ? 'next' : 'previous'} ${t.kind}`;

/** Quoted inside a sentence, so without its own full stop. */
const quote = (s: string) => `“${s.length > 80 ? `${s.slice(0, 79).trimEnd()}…` : s.replace(/\.$/, '')}”`;

/** Everything a new command needs, asked for one step at a time; nothing is saved before a yes. */
function newCommand(text: string, said: string | undefined, toast: (message: string) => void): VoicePending {
  const ask = (message: string): VoicePending => ({ kind: 'ask', message, answer: words => newCommand(text, words, toast) });
  if (said === undefined) return ask(`What do you want to say for ${quote(text)}?`);
  const say = commandPhrase(said);
  if (!say) return ask(`${quote(said)} is taken or too long. What else do you want to say?`);
  const saved = () => useStore.getState().settings?.voice?.commands ?? [];
  const old = saved().find(c => c.say === say);
  return {
    kind: 'confirm',
    message: old ? `Replace “Nekko, ${say}”? It will send ${quote(text)}. ${SAY_YES}` : `“Nekko, ${say}” will send ${quote(text)}. ${SAY_YES}`,
    run: async () => {
      const others = saved().filter(c => c.say !== say);
      if (others.length >= VOICE_LIMITS.commands) throw new Error(`You have ${VOICE_LIMITS.commands} voice commands. Remove one in Settings > Dictation first.`);
      const command: VoiceCommand = { id: old?.id ?? crypto.randomUUID(), say, text: [...text].slice(0, VOICE_LIMITS.text).join('') };
      const voice = useStore.getState().settings?.voice;
      useStore.setState({ settings: await window.nekko.updateSettings({ voice: { ...voice, commands: [...others, command] } }) });
      toast(`Saved. Say “Nekko, ${say}”`);
    },
  };
}

/** The language someone speaks when they only name the other one. */
const spokenLanguage = (): string => {
  const set = useStore.getState().settings?.voice?.language;
  return (set && set !== 'auto' ? set : navigator.language).slice(0, 2).toLowerCase();
};
const languageName = (code: string) => new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;
/** "English ⇄ Japanese" */
export const interpretLabel = (pair: Interpret): string => `${languageName(pair.a)} ⇄ ${languageName(pair.b)}`;

/**
 * Runs one intent and returns what is pending afterwards. `target` is null when
 * no chat is focused; `type` is where words go that are not a command.
 */
export async function runVoiceIntent(intent: VoiceIntent, target: VoiceTarget | null, pending: VoicePending | null, type: (text: string) => void = text => target?.onText(text), current: () => boolean = () => true): Promise<VoicePending | null> {
  if (!current()) return null;
  const store = useStore.getState();
  const toast = (message: string) => { if (current()) store.pushToast('success', message); };
  const titleOf = (sessionId: string) => store.sessions.find((s: SessionSummary) => s.id === sessionId)?.title || 'Untitled chat';
  const openChat = (sessionId: string) => { store.openChatPane(sessionId); toast(`Opened ${titleOf(sessionId)}`); };
  if (CHAT_COMMANDS.has(intent.kind) && !target) { store.pushToast('error', 'Open a chat first'); return pending; }
  switch (intent.kind) {
    case 'dictation': case 'unknown':
      if (pending?.kind === 'ask') return pending.answer(intent.text);
      type(intent.text);
      return pending;
    case 'new-session': await store.newChat(); toast('New chat'); return pending;
    case 'navigate': store.setView(intent.view); toast(`Opened ${translate('en', 'nav.' + intent.view)}`); return pending;
    case 'go': {
      const result = displaysBridge ? await displaysBridge.go(intent.target) : 'not-found';
      if (result === 'needs-access') throw new Error('Switching desktops needs the Accessibility permission: turn on Switch me there in the Agents Screens menu.');
      if (result === 'not-found') throw new Error(`There is no ${intent.target.kind} ${'n' in intent.target ? intent.target.n : 'that way'}.`);
      toast(`Switched to ${goLabel(intent.target)}`);
      return pending;
    }
    case 'open-chat': {
      const result = pickChat(store.sessions, intent.query);
      if ('open' in result) { openChat(result.open); return pending; }
      // A "Nekko, open ..." that names no chat is words, never dropped.
      if (!result.choose.length) { type(intent.text); return pending; }
      return { kind: 'choose', message: "Which chat? Say 'Nekko, the first one' or tap it.", options: result.choose.map(s => ({ label: s.title || 'Untitled chat', run: () => openChat(s.id) })) };
    }
    case 'yes':
      if (pending?.kind !== 'confirm') return pending;
      await pending.run();
      return null;
    case 'no':
      if (pending) toast('Cancelled');
      return null;
    case 'pick': {
      const chosen = pending?.kind === 'choose' ? pending.options[intent.n - 1] : undefined;
      if (!chosen) return pending;
      await chosen.run();
      return null;
    }
  }
  // Chat commands: a focused composer is guaranteed above.
  const t = target!;
  const id = t.sessionId;
  const session = store.sessions.find((s: SessionSummary) => s.id === id);
  const title = titleOf(id);
  switch (intent.kind) {
    case 'erase': if (t.onErase()) toast('Erased'); return pending;
    case 'edit':
      if (t.onEdit(intent)) toast(intent.op === 'restore' ? 'Put back' : intent.op === 'delete' || !intent.to ? 'Deleted' : 'Changed');
      // A phrase the box does not hold: it may not have been a command at all.
      else if (intent.op === 'replace') type(intent.text);
      return pending;
    case 'add-command': {
      const text = (intent.text ?? t.lastWords?.() ?? '').trim();
      if (!text) { store.pushToast('info', 'Write what it should send first, then add the command.'); return pending; }
      return newCommand(text, intent.say, toast);
    }
    case 'custom': {
      const command = store.settings?.voice?.commands?.find(c => c.id === intent.id);
      if (!command) return pending;
      t.onText(command.text, true);
      if (current() && await t.onSend()) toast(`Sent “${command.say}”`);
      return pending;
    }
    case 'translate': {
      const from = intent.from ?? spokenLanguage();
      if (from === intent.to) { store.pushToast('info', "Name both languages, like 'Nekko, translate Japanese to English'."); return pending; }
      const pair = { a: from as InterpretLanguage, b: intent.to };
      const saved = await window.nekko.setSessionOptions(id, { interpret: pair });
      if (saved) t.onSession?.(saved);
      toast(`Translating ${interpretLabel(pair)}`);
      return pending;
    }
    case 'stop-translating': {
      const saved = await window.nekko.setSessionOptions(id, { interpret: null });
      if (saved) t.onSession?.(saved);
      toast('Stopped translating');
      return pending;
    }
    case 'clear': t.onClear(); toast('Cleared'); return pending;
    case 'send': if (await t.onSend()) toast('Sent'); return pending;
    case 'status': {
      const waiting = (await window.nekko.pendingInput().catch(() => ({} as Record<string, PendingInput>)))[id];
      if (!current()) return null;
      toast(statusLine({ title, running: !!getLiveRun(id), pending: waiting, stalled: session?.stalled, step: describeRun(id), watchingPr: (session?.activeWatchCount ?? 0) > 0 }));
      return pending;
    }
    case 'archive-session':
      return { kind: 'confirm', message: `Archive "${title}"? ${SAY_YES}`, run: async () => { if (!current()) return; await store.archiveChat(id); toast(`Archived ${title}`); } };
    case 'ship': {
      const prs: PrInfo[] = store.prsBySession[id] ?? [];
      const waiting = (await window.nekko.pendingInput().catch(() => ({} as Record<string, PendingInput>)))[id];
      if (!current()) return null;
      const action = shipAction({ prs, running: !!getLiveRun(id), pending: waiting });
      // A turn waiting on a question is answered with free text: a send would queue behind that same turn.
      const goAhead = async () => {
        if (!current()) return;
        const asked = waiting?.question;
        if (asked) {
          await window.nekko.answerQuestion(id, asked.callId, asked.questions.map(q => ({ questionId: q.id, labels: [], note: GO_AHEAD })));
          toast('Sent');
          return;
        }
        t.onText(GO_AHEAD, true);
        if (current() && await t.onSend()) toast('Sent');
      };
      if (action === 'go-ahead') { await goAhead(); return pending; }
      if (action === 'still-working') { toast("It's still working"); return pending; }
      if (action === 'nothing') { toast('Nothing to ship'); return pending; }
      const pr = prs.find(p => p.state === 'open')!;
      // A GitHub stack is reviewed and merged on GitHub, as the PR card's Merge button does.
      const merge = pr.stack
        ? async () => { if (!current()) return; void window.nekko.openPath(pr.url).catch(() => {}); toast(`Opening ${prLabel(pr)} on GitHub`); }
        : async () => { if (!current()) return; toast(`Merging ${prLabel(pr)}`); await runPrAction(id, pr.url, 'merge'); };
      if (action === 'ask') {
        return { kind: 'choose', message: `${title} has a question waiting for you. Say 'Nekko, the first one' or 'the second one', or tap one.`, options: [{ label: `Merge ${prLabel(pr)}`, run: merge }, { label: 'Go ahead', run: goAhead }] };
      }
      if (pr.stack) { await merge(); return pending; }
      return { kind: 'confirm', message: `Merge ${prLabel(pr)}? ${SAY_YES}`, run: merge };
    }
  }
  return pending;
}

/** What every dictation button draws: one microphone for the whole app. */
export interface VoiceSnapshot {
  listening: boolean;
  busy: 'starting' | 'transcribing' | null;
  level: number;
  heard: string;
  pending: VoicePending | null;
  error: string;
  /** The chat whose button turned listening on. */
  owner: string | null;
  /** Bumped when buttons mount or unmount, so the one showing the strip can move. */
  version: number;
}

let snap: VoiceSnapshot = { listening: false, busy: null, level: 0, heard: '', pending: null, error: '', owner: null, version: 0 };
const listeners = new Set<() => void>();
const set = (patch: Partial<VoiceSnapshot>) => { snap = { ...snap, ...patch }; listeners.forEach(fn => fn()); };
const targets = new Map<string, Array<() => VoiceTarget>>();
let capture: { stop(): number[]; abort(): void } | null = null;
let offStop: (() => void) | null = null;
let expiry: ReturnType<typeof setTimeout> | undefined;
/** How long a confirm or choice waits for an answer: a stray "Nekko, yes" much later must not merge. */
export const PENDING_TTL_MS = 60_000;
/** A pause right after "Nekko" cuts it into its own segment; it still addresses a segment this soon after. */
export const WAKE_CARRY_MS = 5_000;
let carried: { wake: string; at: number } | null = null;
let transcribeFailing = false;
/** Last failed transcription in this dictation, even if a later segment succeeds. */
let lastFailure: string | null = null;
/** The chat whose Send is waiting for its last words: they land there even when another chat is opened meanwhile. */
let finishing: string | null = null;
/** Whether that chat is still the one in front of the person. Left, its words are typed and no command runs. */
let stillThere: () => boolean = () => true;
/** "Nekko, send it" among the last words sent the message: that was the one send, and later words stay in the draft. */
let spokenSend = false;
/** While Send waits, a spoken send is that same send: it too refuses when words were lost, and is counted. */
const sendOnce = (target: VoiceTarget): VoiceTarget => ({
  ...target,
  async onSend() {
    // A segment after this one can still fail, and a message that went cannot be taken back.
    const epoch = generation;
    await queue.transcribed();
    if (epoch !== generation || leftSend() || lastFailure !== null || spokenSend) return false;
    const sent = await target.onSend();
    if (sent) spokenSend = true;
    return sent;
  },
});
const leftSend = () => finishing !== null && !stillThere();
let generation = 0;

function setPending(pending: VoicePending | null): void {
  // An unchanged pending keeps its clock: talking on must not keep a confirm alive.
  if (pending === snap.pending) return;
  clearTimeout(expiry);
  if (pending) expiry = setTimeout(() => { if (snap.pending === pending) set({ pending: null }); }, PENDING_TTL_MS);
  set({ pending });
}

const targetFor = (id: string | null | undefined) => (id ? targets.get(id)?.at(-1) : undefined);
const focusedTarget = () => targetFor(finishing ?? useStore.getState().activeSessionId);
// Dictated words are never lost: the focused chat, else the chat that turned listening on, else any mounted composer.
function textTarget(): (() => VoiceTarget) | undefined {
  if (finishing) return targetFor(finishing);
  return focusedTarget() ?? targetFor(snap.owner) ?? [...targets.values()].at(-1)?.at(-1);
}

function typeText(text: string): void {
  const target = textTarget();
  if (target) { target().onText(text); return; }
  // No composer on screen (Settings, Models, ...): the words wait in the owning chat's saved draft,
  // which its composer restores when the chat opens.
  const id = finishing ?? snap.owner;
  if (!id) return;
  const parked = loadDraft(id);
  const current = parked?.text ?? '';
  saveDraft(id, { text: current + (current && !/\s$/.test(current) ? ' ' : '') + text, images: parked?.images ?? [], videos: parked?.videos ?? [] });
  const store = useStore.getState();
  store.pushToast('success', `Added to ${store.sessions.find((s: SessionSummary) => s.id === id)?.title || 'Untitled chat'} draft`);
}

async function act(intent: VoiceIntent, epoch = generation): Promise<void> {
  const current = () => epoch === generation && !leftSend();
  if (epoch !== generation) return;
  if (leftSend()) {
    // "Nekko, ..." that names no command is words too. An answer to a voice question is not composer text.
    if ((intent.kind === 'dictation' || intent.kind === 'unknown') && snap.pending?.kind !== 'ask') typeText(intent.text);
    return;
  }
  try {
    const before = snap.pending;
    const target = focusedTarget()?.() ?? null;
    const pending = await runVoiceIntent(intent, target && finishing ? sendOnce(target) : target, before, typeText, current);
    if (!current()) return;
    setPending(pending);
    // With no composer on screen there is no strip to show a list on.
    if (snap.pending && snap.pending !== before && !targets.size) useStore.getState().pushToast('info', snap.pending.message);
  }
  catch (e) {
    if (!current()) return;
    useStore.getState().pushToast('error', (e as Error).message);
    // A confirm whose action failed is answered; leaving it up invites a second try by accident.
    if (intent.kind === 'yes' || intent.kind === 'pick') setPending(null);
  }
}

async function applyText(transcript: string, epoch: number): Promise<void> {
  if (epoch !== generation) return;
  const voice = useStore.getState().settings?.voice;
  if (!voice?.enabled) return;
  const text = spellNekko(transcript);
  set({ heard: text });
  if (voice.commandsEnabled === false) { await act({ kind: 'dictation', text }, epoch); return; }
  const carry = carried && Date.now() - carried.at <= WAKE_CARRY_MS ? `${carried.wake} ` : '';
  // A wake word left alone at the end waits for the next segment; carried too late, it is dropped (it holds no words).
  const { rest, wake } = splitWakeTail(carry + text);
  carried = wake ? { wake, at: Date.now() } : null;
  // The whole answer to "what do you want to say", even when it sounds like a command.
  if (snap.pending?.kind === 'ask' && rest && splitVoiceSegments(rest)[0]?.kind !== 'no') { await act({ kind: 'dictation', text: rest }, epoch); return; }
  for (const intent of splitVoiceSegments(rest, voice.commands)) {
    if (epoch !== generation) return;
    await act(intent, epoch);
  }
}

// Keep engine requests serial even when abort replaces the application queue.
let transcribing: Promise<unknown> = Promise.resolve();
function segmentQueue(epoch: number) {
  return createSegmentQueue(wav => {
    const result = transcribing.then(() => {
      if (epoch !== generation) return '';
      const pair = textTarget()?.().interpret;
      return pair ? window.nekko.voiceTranscribe(wav, pair) : window.nekko.voiceTranscribe(wav);
    });
    transcribing = result.catch(() => {});
    return result;
  }, text => {
    if (epoch !== generation) return;
    transcribeFailing = false;
    return applyText(text, epoch);
  }, e => {
    if (epoch !== generation) return;
    // Said once per failing run, not on every pause, while the engine keeps refusing. A waiting Send says its own.
    if (!transcribeFailing && !(finishing && lastFailure !== null)) useStore.getState().pushToast('error', `Could not turn speech into text: ${(e as Error)?.message ?? e}`);
    transcribeFailing = true;
  });
}
let queue = segmentQueue(generation);
/** Counts recordings: words still on their way from the one before must not fail the Send of this one. */
let recording = 0;
const failedIn = (mine: number, epoch: number) => (e: unknown) => {
  if (epoch === generation && mine === recording) lastFailure = (e as Error)?.message ?? String(e);
};
let abandoned: Promise<unknown> = Promise.resolve();

function end({ keepStop = false, keepQuestion = false } = {}): void {
  capture = null;
  if (!keepStop) { offStop?.(); offStop = null; }
  if (!keepQuestion) setPending(null);
  set({ listening: false, level: 0 });
}

export const voiceListener = {
  subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  snapshot: () => snap,
  /** A mounted composer. Listening carries on with none (a page with no chat): words then go to the owner's saved draft. */
  register(sessionId: string, target: () => VoiceTarget): () => void {
    targets.set(sessionId, [...(targets.get(sessionId) ?? []), target]);
    set({ version: snap.version + 1 });
    return () => {
      const rest = (targets.get(sessionId) ?? []).filter(t => t !== target);
      if (rest.length) targets.set(sessionId, rest); else targets.delete(sessionId);
      set({ version: snap.version + 1 });
    };
  },
  /** The chat whose button shows the strip and any confirm. */
  displaySessionId(): string | undefined { return textTarget()?.().sessionId; },
  async start(owner: string): Promise<'started' | 'setup' | 'failed'> {
    // A waiting Send still reads this dictation's failures, so a new one cannot start over it.
    if (capture || snap.busy === 'starting' || finishing) return 'started';
    const epoch = generation;
    set({ busy: 'starting', error: '' });
    // The toggle-off tail still applies after listening ends, so a carried wake word is reset here, not there.
    transcribeFailing = false; lastFailure = null; carried = null;
    const failed = failedIn(++recording, epoch);
    // Subscribed before the microphone opens, so a lock or voice-off while it opens is not missed.
    // Voice-off is watched here, not in a composer, because listening outlives every composer.
    const stop = () => { if (epoch === generation) voiceListener.abort(); };
    const offs = [window.nekko.onVoiceLockStop?.(stop), useStore.subscribe(s => { if (!s.settings?.voice?.enabled) stop(); })];
    let closed = false;
    const off = () => { if (closed) return; closed = true; offs.forEach(fn => fn?.()); if (offStop === off) offStop = null; };
    offStop = off;
    try {
      const voice = useStore.getState().settings?.voice;
      const status = await window.nekko.voiceStatus();
      if (epoch !== generation) { off(); return 'failed'; }
      if (!voice?.enabled || !status.installed) { off(); set({ busy: null }); return 'setup'; }
      const local = await startVoiceCapture({ ...voice, onLevel: level => { if (epoch === generation) set({ level }); }, onSilence: () => {}, onSegment: wav => { if (epoch === generation) queue.push(wav, failed); } });
      if (epoch !== generation || !useStore.getState().settings?.voice?.enabled) { off(); local.abort(); return 'failed'; }
      capture = local;
      offStop = off;
      set({ listening: true, busy: null, owner, heard: '', level: 0 });
      return 'started';
    } catch (e) { off(); if (epoch === generation) set({ busy: null, error: (e as Error).message }); return 'failed'; }
  },
  /** Toggle off: the words spoken just before still count. */
  async stop(): Promise<void> {
    const current = capture;
    if (!current) return;
    const epoch = generation;
    const pendingQueue = queue;
    // Keep lock/voice-off protection until even the toggle-off tail has applied.
    const off = offStop;
    // During Send, an answer to a voice setup question is not composer text.
    end({ keepStop: true, keepQuestion: finishing !== null && snap.pending?.kind === 'ask' });
    try {
      const tail = current.stop();
      if (tail.length) pendingQueue.push(tail, failedIn(recording, epoch));
      if (pendingQueue.waiting()) set({ busy: 'transcribing' });
      await pendingQueue.drain();
    } finally {
      off?.();
      if (epoch === generation && snap.busy === 'transcribing') set({ busy: null });
    }
  },
  /** A Send is waiting for the last words: the microphone is off until it is done. */
  sendWaiting(): boolean { return finishing !== null; },
  /** Words for this chat are still being said or turned into text. */
  dictatingIn(sessionId: string): boolean {
    return (snap.listening || snap.busy === 'transcribing') && voiceListener.displaySessionId() === sessionId;
  },
  /**
   * Send while dictating: stop listening and wait for the last words. True once they are all in the
   * draft; false when the words themselves said to send, or some were lost (said in a toast) or a lock dropped them, so nothing half-heard is sent.
   * Once `there` says the chat was left, its last words are still typed there, but no command in them runs.
   */
  async finish(sessionId: string, there: () => boolean = () => true): Promise<boolean> {
    const epoch = generation;
    finishing = sessionId;
    stillThere = there;
    spokenSend = false;
    set({ version: snap.version + 1 });
    try {
      if (capture) await voiceListener.stop(); else await queue.drain();
    } finally {
      finishing = null;
      stillThere = () => true;
      set({ version: snap.version + 1 });
    }
    if (epoch !== generation) return false;
    if (lastFailure === null) return !spokenSend;
    useStore.getState().pushToast('error', `Not sent: some words could not be turned into text. ${lastFailure}`.trim());
    return false;
  },
  /** Voice switched off or the screen locked: drop the unfinished tail. */
  abort(): void {
    generation++;
    abandoned = Promise.all([abandoned, queue.drain()]);
    queue = segmentQueue(generation);
    carried = null;
    const current = capture;
    end();
    set({ busy: null });
    current?.abort();
  },
  /** A tap on Confirm, Cancel or a listed chat. */
  answer: (intent: VoiceIntent) => act(intent),
  dismissError: () => set({ error: '' }),
  drain: async () => { await Promise.all([abandoned, queue.drain()]); },
};
