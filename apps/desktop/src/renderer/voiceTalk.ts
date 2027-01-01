import type { AgentEvent, ChatMessage, Session } from '@nekko-agent/shared';
import { useStore } from './store.js';
import { loadSession } from './sessionCache.js';
import { onRunOrphaned } from './liveRuns.js';
import { startVoiceCapture } from './voiceCapture.js';
import { onlyAnnotations } from './voiceSegments.js';
import { spellNekko } from './voiceCommands.js';
import { voiceListener } from './voiceActions.js';
import { speakLocally } from './speakLocally.js';

/*
 * Talk: a spoken conversation with one chat, the phones' Talk on the desktop.
 * Listen, send what was said, read the reply aloud, listen again. Half duplex:
 * the microphone is closed while the agent works and while the reply is read,
 * so the app never hears itself. It starts only from the Talk button, stays
 * with the chat it started in, and never starts again by itself.
 */

export type TalkPhase = 'starting' | 'listening' | 'waiting' | 'speaking';
export interface TalkSnapshot { sessionId: string | null; phase: TalkPhase | null; level: number; heard: string; error: string; /** The chat `error` belongs to. */ errorFor: string | null }
/** Sends what was said. False when the chat refused it. */
export type TalkSend = (text: string) => Promise<boolean>;

/** With nothing said for this long, Talk ends rather than leave the microphone open. */
export const TALK_SILENCE_MS = 40_000;
/** A reply slower than this ends Talk: the microphone must not reopen long after the person walked away. */
export const TALK_REPLY_MS = 300_000;

const IDLE: TalkSnapshot = { sessionId: null, phase: null, level: 0, heard: '', error: '', errorFor: null };
let snap = IDLE;
const listeners = new Set<() => void>();
const set = (patch: Partial<TalkSnapshot>) => { snap = { ...snap, ...patch }; listeners.forEach((fn) => fn()); };
let active: { sessionId: string; stop: AbortController } | null = null;

/** Rejects when `signal` aborts, and runs what `setup` returns once it settles either way. */
function until<T>(signal: AbortSignal, setup: (resolve: (value: T) => void, reject: (error: Error) => void) => () => void): Promise<T> {
  return new Promise((resolve, reject) => {
    let cleanup: (() => void) | undefined;
    let settled = false;
    const settle = (act: () => void) => { if (settled) return; settled = true; signal.removeEventListener('abort', abort); cleanup?.(); act(); };
    const abort = () => settle(() => reject(new Error('stopped')));
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort);
    cleanup = setup((value) => settle(() => resolve(value)), (error) => settle(() => reject(error)));
    if (settled) cleanup();
  });
}

/** One utterance, as text. A cough or a tag like [Music] keeps listening. */
async function listen(signal: AbortSignal): Promise<string> {
  const deadline = Date.now() + TALK_SILENCE_MS;
  for (;;) {
    set({ phase: 'listening', level: 0 });
    const wav = await until<number[]>(signal, (resolve, reject) => {
      let over = false;
      let capture: Awaited<ReturnType<typeof startVoiceCapture>> | undefined;
      const timer = setTimeout(() => reject(new Error('Talk stopped: nothing was said.')), Math.max(0, deadline - Date.now()));
      startVoiceCapture({
        ...useStore.getState().settings?.voice,
        onLevel: (level) => { if (!over) set({ level }); },
        onSilence: () => {},
        onSegment: resolve,
      }).then((opened) => { if (over) opened.abort(); else capture = opened; }, reject);
      return () => { over = true; clearTimeout(timer); capture?.abort(); };
    });
    const text = (await window.nekko.voiceTranscribe(wav)).trim();
    if (signal.aborted) throw new Error('stopped');
    if (text && !onlyAnnotations(text)) return spellNekko(text);
  }
}

/**
 * The reply to `said`: the last thing the agent wrote after that message.
 * Undefined while the message is not in the chat yet, so another turn ending
 * first (a Claude Code wake-up) is never read as the answer.
 */
export function talkReply(messages: readonly ChatMessage[], before: ReadonlySet<string>, said: string): ChatMessage | null | undefined {
  const at = messages.findIndex((m) => !before.has(m.id) && m.role === 'user' && m.content.includes(said));
  if (at < 0) return undefined;
  return messages.slice(at + 1).filter((m) => m.role === 'assistant' && m.content.trim()).at(-1) ?? null;
}

/** Sends `said` and waits for the turn it starts to end. */
async function ask(sessionId: string, said: string, send: TalkSend, signal: AbortSignal): Promise<string> {
  set({ phase: 'waiting', heard: said, level: 0 });
  const before = new Set(((await loadSession(sessionId)) as Session | null)?.messages.map((m) => m.id));
  if (signal.aborted) throw new Error('stopped');
  return until<string>(signal, (resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Talk stopped: the reply is taking a while. It will be in the chat.')), TALK_REPLY_MS);
    const ended = async () => {
      const reply = talkReply((await loadSession(sessionId))?.messages ?? [], before, said);
      if (reply === undefined) return;
      if (!reply) reject(new Error('Talk stopped: the reply has nothing to read aloud. Check the chat.'));
      else if (reply.interrupted) reject(new Error('Talk stopped: the reply did not finish.'));
      else resolve(reply.content);
    };
    const offs = [
      window.nekko.onAgentEvent((e: AgentEvent) => {
        if (e.sessionId !== sessionId) return;
        if (e.type === 'done') void ended().catch(reject);
        else if (e.type === 'error') reject(new Error('Talk stopped: the reply failed. Check the chat.'));
        else if (e.type === 'question' || e.type === 'tool_approval_required' || e.type === 'secret_request') reject(new Error('Talk stopped: the chat needs your answer.'));
      }),
      onRunOrphaned((id) => { if (id === sessionId) reject(new Error('Talk stopped: the reply did not finish.')); }),
    ];
    send(said).then((sent) => { if (!sent) reject(new Error('Talk stopped: the message was not sent. Your words are in the message box.')); }, reject);
    return () => { clearTimeout(timer); offs.forEach((off) => off()); };
  });
}

export const voiceTalk = {
  subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  snapshot: () => snap,
  /** Runs until stopped. `setup` when dictation has no engine yet: Talk listens with the same one. */
  async start(sessionId: string, send: TalkSend): Promise<'ended' | 'setup'> {
    if (active) return 'ended';
    if (!useStore.getState().settings?.voice?.enabled) return 'setup';
    const run = active = { sessionId, stop: new AbortController() };
    const { signal } = run.stop;
    // One microphone: Talk takes it over, and drops what dictation had not typed yet.
    voiceListener.abort();
    set({ ...IDLE, sessionId, phase: 'starting' });
    const stop = () => { if (active === run) voiceTalk.stop(); };
    const offs = [window.nekko.onVoiceLockStop?.(stop), useStore.subscribe((s) => { if (!s.settings?.voice?.enabled) stop(); })];
    let error = '';
    try {
      const status = await window.nekko.voiceStatus();
      if (signal.aborted) return 'ended';
      if (!status.installed) return 'setup';
      for (;;) {
        const said = await listen(signal);
        const reply = await ask(sessionId, said, send, signal);
        set({ phase: 'speaking' });
        await speakLocally(reply, signal, useStore.getState().settings?.voice?.language);
        if (signal.aborted) return 'ended';
      }
    } catch (e) {
      if (!signal.aborted) error = (e as Error)?.message || 'Talk stopped.';
      return 'ended';
    } finally {
      offs.forEach((off) => off?.());
      if (active === run) { active = null; set({ ...IDLE, error, errorFor: error ? sessionId : null }); }
    }
  },
  /** Ends Talk, in `sessionId` only when given. A message already sent keeps its reply; unsent speech is dropped. */
  stop(sessionId?: string): void {
    if (!active || (sessionId && active.sessionId !== sessionId)) return;
    const run = active;
    active = null;
    set(IDLE);
    run.stop.abort();
  },
  dismissError: () => set({ error: '', errorFor: null }),
};
