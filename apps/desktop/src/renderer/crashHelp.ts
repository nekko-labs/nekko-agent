import type { EngineCrash } from '@nekko-agent/shared';
import { openFeedback } from './components/FeedbackSheet.js';
import { isScreenWindow } from './displays.js';
import { en } from './i18n.js';
import { useStore, type View } from './store.js';

/**
 * When the engine exits on its own and comes back (main/engine-process.ts
 * `onRecovered`), offer to tell the team what happened: a toast whose
 * "Send report" opens Send feedback with the crash written up (the summary,
 * and a description of what went wrong and what the person was doing) and
 * the app info (with the support code, while reports are on) switched on.
 *
 * Works whether or not usage reports are on: the app knows about its own
 * crash, so nothing has to identify anyone to offer help. At most one offer
 * an hour, across every window (they share localStorage), and never from a
 * window on another display.
 */

export const OFFER_EVERY_MS = 60 * 60 * 1000;
const LAST_OFFER_KEY = 'nekko.crashHelp.lastOffer';

/** Whether to offer now, recording the offer when it is made. */
export function claimOffer(now: number, store: Pick<Storage, 'getItem' | 'setItem'>): boolean {
  const saved = store.getItem(LAST_OFFER_KEY);
  const last = saved === null ? NaN : Number(saved);
  if (Number.isFinite(last) && now - last < OFFER_EVERY_MS) return false;
  store.setItem(LAST_OFFER_KEY, String(now));
  return true;
}

export function crashSummary(exit: string): string {
  return `Nekko's engine stopped unexpectedly (${exit})`;
}

/** What the exits seen most often mean, in words a person can read past. */
const EXIT_MEANINGS: Record<string, string> = {
  '0xC0000409': 'a Windows fast-fail: the engine stopped itself after it hit a problem it could not recover from',
  '0xC0000005': 'a Windows access violation: the engine touched memory it should not have',
  '0xC00000FD': 'a stack overflow',
  '101': 'a Rust panic: the engine hit a check it could not recover from',
  SIGSEGV: 'a memory fault',
  SIGABRT: 'the engine aborted itself',
  SIGKILL: 'the engine was killed, often by the system when memory runs out',
  SIGBUS: 'a memory fault',
  SIGILL: 'an illegal instruction',
};

/** 40 seconds, 12 minutes, 3 hours. */
export function roughDuration(ms: number): string {
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return unit(s, 'second');
  const m = Math.round(s / 60);
  if (m < 90) return unit(m, 'minute');
  return unit(Math.round(m / 60), 'hour');
}

/** What the person was doing when it stopped, as far as this window knows. */
export interface CrashContext {
  /** The screen showing, by its name in the rail. */
  screen?: string;
  /** The model the current chat uses, on the Agents screen. */
  model?: string;
}

/**
 * The description the crash offer fills in: what went wrong (how the engine
 * exited, what that means, how long it had run and the last error it
 * printed), then the steps to reproduce as far as the app knows them, ending
 * on a line for the person to add what they did. Plain text, well inside the
 * note's 4,000 characters (`lastError` is capped at 600).
 */
export function crashDescription(crash: EngineCrash, context: CrashContext = {}): string {
  const meaning = EXIT_MEANINGS[crash.exit];
  const ran = crash.ranForMs !== undefined ? ` after running for ${roughDuration(crash.ranForMs)}` : '';
  const wrong = [
    'What went wrong',
    `Nekko's engine stopped on its own${ran}, then restarted.`,
    `How it stopped: ${crash.exit}${meaning ? `, ${meaning}` : ''}.`,
    ...(crash.lastError ? [`Its last error: ${crash.lastError}`] : []),
  ];
  const doing = context.screen
    ? `I was on the ${context.screen} screen${context.model ? `, using ${context.model}` : ''}.`
    : null;
  const steps = [
    'Steps to reproduce',
    ...(doing ? [`1. ${doing}`] : []),
    `${doing ? 2 : 1}. Right before it stopped, I: `,
  ];
  return `${wrong.join('\n')}\n\n${steps.join('\n')}`;
}

/** This window's side of `CrashContext`, read when the offer is taken. */
export function crashContext(state: { view: View; activeModelId: string | null; models: { id: string; name: string }[] }): CrashContext {
  const screen = en[`nav.${state.view}` as keyof typeof en];
  const model = state.view === 'command' && state.activeModelId
    ? state.models.find(m => m.id === state.activeModelId)?.name ?? state.activeModelId
    : undefined;
  return { ...(screen ? { screen } : {}), ...(model ? { model } : {}) };
}

export function startCrashHelp(): () => void {
  if (isScreenWindow) return () => {};
  return window.nekko.onEngineRecovered?.((crash) => {
    let offer = true;
    try { offer = claimOffer(Date.now(), localStorage); } catch { /* no storage: offer anyway */ }
    if (!offer) return;
    // Read now, while the screen is still the one the person was on.
    const description = crashDescription(crash, crashContext(useStore.getState()));
    useStore.getState().pushToast('error', "Nekko's engine stopped unexpectedly and restarted. Tell us what happened?", {
      action: { label: 'Send report', run: () => openFeedback('crash', { kind: 'improve', summary: crashSummary(crash.exit), description, includeInfo: true }) },
    });
  }) ?? (() => {});
}
