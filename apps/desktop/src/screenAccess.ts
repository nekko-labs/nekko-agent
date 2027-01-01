/**
 * Screen Recording on macOS, asked by Nekko before macOS asks.
 *
 * A model's window capture tool (`main/windowCapture.ts`) needs Screen
 * Recording to list or capture other apps' windows, and the first listing is
 * what makes macOS show its own prompt. Showing that prompt with no warning in
 * the middle of a reply is what this module prevents: until Screen Recording is
 * on, the tool does not touch the OS. It tells the chat instead, the chat shows
 * a card that says why, and only the card's Allow makes macOS ask.
 *
 * Shared by main (the gate and the handlers), preload (the bridge) and the
 * renderer (the card). Kept out of `IpcChannels` like the window chrome: these
 * are desktop-shell channels answered by Electron main, never by the engine.
 */

export const SCREEN_ACCESS_STATE_CHANNEL = 'screen-access:state';
export const SCREEN_ACCESS_REQUEST_CHANNEL = 'screen-access:request';
export const SCREEN_ACCESS_SETTINGS_CHANNEL = 'screen-access:settings';
/** main → every app window: a chat's capture tool needed Screen Recording. */
export const SCREEN_ACCESS_NEEDED_EVENT = 'screen-access:needed';

/**
 * - `granted`: on (and every platform without the setting).
 * - `ask`: off, and Nekko has never asked. The card's Allow makes macOS ask.
 * - `off`: off after Nekko asked once. macOS will not ask again by itself, so
 *   the card opens System Settings instead.
 */
export type ScreenAccessState = 'granted' | 'ask' | 'off';

export interface ScreenAccessNeeded {
  sessionId: string;
  state: ScreenAccessState;
}

export interface ScreenAccessBridge {
  state: () => Promise<ScreenAccessState>;
  /** Marks Screen Recording as asked and makes macOS show its prompt. */
  request: () => Promise<ScreenAccessState>;
  openSettings: () => Promise<void>;
  onNeeded: (listener: (needed: ScreenAccessNeeded) => void) => () => void;
}

/** Where macOS keeps the switch. */
export const SCREEN_ACCESS_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';

/**
 * What the model reads while the person has not answered yet. It says not to
 * retry, so an agent does not loop on a card nobody has clicked.
 */
export const SCREEN_ACCESS_ASKED = 'Screen Recording is not on yet, so other apps\' windows cannot be listed or captured. Nekko Agent has asked the person in this chat to allow it. Do not retry until they say it is on. This chat\'s own Nekko Browser window can still be captured without it';
