/**
 * The window-chrome contract, shared by main and preload.
 *
 * Nekko Agent draws its own title bar: one strip carrying the wordmark, with the
 * OS buttons sitting in the same line and the same colour as the app behind
 * them. That needs two things crossing the process boundary — the platform, so
 * the renderer knows which side to leave clear, and the theme colours, so the
 * native buttons repaint when the app goes light or dark.
 *
 * Deliberately not part of `IpcChannels`: everything there is routed through
 * the shared Host dispatcher and reimplemented by the web transport, and a
 * browser tab has no window chrome to speak of.
 */

/**
 * Height of the title strip, in CSS pixels.
 *
 * The same number on both sides: the renderer sizes the strip with it and the
 * main process gives the Window Controls Overlay the same height, so the
 * buttons land on the wordmark's line rather than floating above or below it.
 */
// The native caption buttons keep this 38px band. The app's strip is taller
// (46px in styles.css, mark centred at 29px) for breathing room, and its trailing toolbar sits on
// this band's bottom edge so it lines up with the buttons.
export const TITLEBAR_HEIGHT = 38;

/** Preferred OS languages, available to the renderer on its first render. */
export const SYSTEM_LANGUAGES_ARG = '--nekko-system-languages=';

/** Renderer → main, fire-and-forget: repaint the native buttons for a theme. */
export const TITLEBAR_OVERLAY_CHANNEL = 'chrome:titlebar-overlay';

/** Main → renderer: Ctrl+R was pressed and the page reloads after this many ms. */
export const PAGE_RELOADING_EVENT = 'chrome:page-reloading';

/**
 * Renderer → main, fire-and-forget: the page is listening for deep links. A
 * link sent before this (a cold launch from a notification) would be dropped,
 * so main holds it until then.
 */
export const DEEP_LINKS_READY_CHANNEL = 'chrome:deep-links-ready';

/** Renderer → main: the last mouse press or Tab in this window, plugin frames included (`main/modProtocol.ts`). */
export const FRAME_INPUT_CHANNEL = 'chrome:frame-input';

/** What main last saw of the person's mouse and Tab key; `x` and `y` are in the page's own pixels. */
export interface FrameInputReport {
  last: { kind: 'press' | 'tab'; age: number; x?: number; y?: number } | null;
  assistive: boolean;
  /** Which of the page's frames has the focus, in `window.frames` order; -1 for the page itself. */
  focused: number;
}

/** How long the page gets to fade its cover in before a reload. */
export const RELOAD_FADE_MS = 120;

export interface TitleBarOverlayTheme {
  /** Background behind the native minimise/maximise/close buttons. */
  color: string;
  /** The glyphs themselves. */
  symbolColor: string;
  /** The theme's `--paper`, for the next launch's window background (#5017). Not part of the overlay. */
  paper?: string;
}

/** What the preload bridge exposes as `window.nekkoChrome`. */
export interface WindowChromeBridge {
  /** `process.platform`; the renderer only cares whether it is `'darwin'`. */
  serviceControl: (action: import('./engineChannels.js').ServiceAction) => Promise<import('./engineChannels.js').ServiceStatus>;
  reportNotificationVisibility: (report: import('./notificationVisibility.js').NotificationVisibilityReport) => void;
  /** Ask the shell for an OS notification about a billing notice. Main picks the words from the kind. */
  postBillingNotice: (kind: string, id: string) => void;
  /** The language the page is in, for the tray, the menus and notifications. */
  reportLanguage: (lang: string, pack?: Readonly<Record<string, string>>) => void;
  /** The page's deep-link listeners are attached (`DEEP_LINKS_READY_CHANNEL`). */
  deepLinksReady: () => void;
  platform: string;
  systemLanguages: readonly string[];
  titleBarHeight: number;
  setTitleBarOverlay: (theme: TitleBarOverlayTheme) => void;
  /** Settings' text size: Chromium's page zoom, so every coordinate scales alike. */
  setPageZoom: (factor: number) => void;
  onPageReloading: (listener: (fadeMs: number) => void) => void;
  /** Local dictionary suggestions for one composer word. */
  spellingSuggestions: (word: string) => string[];
  /** The last mouse press or Tab anywhere in the window, plugin frames included. */
  lastFrameInput: () => Promise<FrameInputReport>;
  /** Multi-monitor screen windows (see `displayWindows.ts`). */
  displays: import('./displayWindows.js').DisplaysBridge;
  /** Screen Recording, asked in the chat before macOS asks (see `screenAccess.ts`). */
  screenAccess: import('./screenAccess.js').ScreenAccessBridge;
}
