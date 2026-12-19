import { useEffect, useState } from 'react';
import type { ScreenAccessBridge, ScreenAccessState } from '../../screenAccess.js';

/** The bridge, or undefined outside the desktop shell (the Local Web UI has no Screen Recording). */
const bridge: ScreenAccessBridge | undefined = typeof window === 'undefined'
  ? undefined
  : (window as unknown as { nekkoChrome?: { screenAccess?: ScreenAccessBridge } }).nekkoChrome?.screenAccess;

/** `waiting`: Allow was pressed and macOS's own window is up (or System Settings is open). */
export type CardPhase = Exclude<ScreenAccessState, 'granted'> | 'waiting' | 'on';

export const SCREEN_CARD_TEXT: Record<CardPhase, { title: string; body: string }> = {
  ask: {
    title: 'Let this agent take screenshots of your windows?',
    body: 'It wants to look at an app window to check its work. macOS calls this Screen Recording and will ask you next. Agents see the names of open windows and capture only the one they pick.',
  },
  waiting: {
    title: 'Turn on Nekko Agent in the macOS window.',
    body: 'macOS may ask you to quit and reopen Nekko Agent first. Your chats stay where they are.',
  },
  off: {
    title: 'Screen Recording is off for Nekko Agent.',
    body: 'macOS won’t ask again by itself. Turn it on in System Settings › Privacy & Security › Screen & System Audio Recording.',
  },
  on: {
    title: 'Screen Recording is on.',
    body: 'Ask the agent to try again.',
  },
};

/**
 * Shown above the box when this chat's agent needed Screen Recording to take a
 * screenshot. macOS only asks after Allow here, never on its own mid-reply.
 */
export function ScreenAccessCard({ sessionId }: { sessionId: string }) {
  const [phase, setPhase] = useState<CardPhase | null>(null);

  useEffect(() => bridge?.onNeeded((needed) => {
    const next = needed.state;
    if (needed.sessionId !== sessionId || next === 'granted') return;
    // A card already waiting on macOS keeps waiting; a new need never resets it.
    setPhase((p) => (p === 'waiting' ? p : next));
  }), [sessionId]);

  // While macOS (or System Settings) is up, notice the switch turning on.
  useEffect(() => {
    if (phase !== 'waiting' || !bridge) return;
    const t = setInterval(() => { void bridge.state().then((s) => { if (s === 'granted') setPhase('on'); }).catch(() => undefined); }, 1500);
    return () => clearInterval(t);
  }, [phase]);

  if (!phase || !bridge) return null;
  const text = SCREEN_CARD_TEXT[phase];
  const allow = () => { setPhase('waiting'); void bridge.request().then((s) => { if (s === 'granted') setPhase('on'); }).catch(() => undefined); };
  const settings = () => { setPhase('waiting'); void bridge.openSettings().catch(() => undefined); };
  return (
    <div className="chat-long-note screen-access-card" role="status" aria-live="polite" data-screen-access={phase}>
      <span className="min-w-0 flex-1">
        <b className={phase === 'on' ? 'text-success' : 'text-ink'}>{text.title}</b> {text.body}
      </span>
      {phase === 'ask' && <button type="button" className="btn btn-primary h-7 px-2.5 py-0 text-xs" onClick={allow}>Allow</button>}
      {(phase === 'off' || phase === 'waiting') && <button type="button" className="btn btn-outline h-7 px-2.5 py-0 text-xs" onClick={settings}>Open System Settings</button>}
      <button type="button" className="btn btn-ghost h-7 px-2 py-0 text-xs" onClick={() => setPhase(null)}>{phase === 'ask' || phase === 'off' ? 'Not now' : 'Close'}</button>
    </div>
  );
}
