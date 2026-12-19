import type { ScreenAccessNeeded, ScreenAccessState } from '../screenAccess.js';

/**
 * The Screen Recording gate (see `../screenAccess.ts`). Everything the OS does
 * is passed in, so the rules are testable without Electron.
 *
 * Electron reads macOS's switch with `CGPreflightScreenCaptureAccess`, which
 * only says on or off: it cannot tell "never asked" from "said no". Nekko keeps
 * its own note that it asked, so a first need shows Allow and a later one
 * points at System Settings, since macOS never shows its prompt twice.
 */
export interface ScreenAccessDeps {
  platform: string;
  /** `systemPreferences.getMediaAccessStatus('screen')`. */
  status: () => string;
  /** Something that makes macOS show its prompt (a screen listing). */
  trigger: () => Promise<unknown>;
  asked: () => boolean;
  markAsked: () => void;
  /** Tell every app window a chat needs it. */
  broadcast: (needed: ScreenAccessNeeded) => void;
  openUrl: (url: string) => Promise<void>;
  settingsUrl: string;
}

export function createScreenAccess(d: ScreenAccessDeps) {
  const state = (): ScreenAccessState => {
    if (d.platform !== 'darwin' || d.status() === 'granted') return 'granted';
    return d.asked() ? 'off' : 'ask';
  };
  return {
    state,
    /** The card's Allow: only now may macOS show its prompt. */
    async request(): Promise<ScreenAccessState> {
      if (state() === 'granted') return 'granted';
      const first = !d.asked();
      d.markAsked();
      // macOS shows its prompt once; after that only System Settings can turn it on.
      if (first) await d.trigger().catch(() => undefined);
      else await d.openUrl(d.settingsUrl).catch(() => undefined);
      return state();
    },
    openSettings: () => d.openUrl(d.settingsUrl),
    /**
     * The capture tool's check before it touches the OS. Anything but
     * `granted` tells the chat, and the tool answers the model without
     * listing windows, so macOS never asks on its own.
     */
    need(sessionId: string): ScreenAccessState {
      const s = state();
      if (s !== 'granted') d.broadcast({ sessionId, state: s });
      return s;
    },
  };
}

export type ScreenAccess = ReturnType<typeof createScreenAccess>;
