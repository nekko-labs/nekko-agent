import { protocol, type Session, type WebContents } from 'electron';
import type { FrameInputReport } from '../windowChrome.js';
import { MOD_SCHEME, modNavigationAllowed, modRequest } from '../modPolicy.js';

/*
 * nekko-mod:// for plugin frames (#4333). Every request goes to the engine
 * (`plugins:asset`), which serves only an active plugin's own files and the
 * content policy each is served under; anything it refuses is a plain 404.
 */

type EngineCall = (channel: string, ...args: unknown[]) => Promise<unknown>;

/** Before the app is ready: a standard, secure scheme, so `'self'` in the policy means the plugin's own files. */
export function registerModScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: MOD_SCHEME, privileges: { standard: true, secure: true } }]);
}

const notFound = () => new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });

/** The response for one frame request. */
export async function modResponse(request: { url: string; method: string }, call: EngineCall): Promise<Response> {
  const req = modRequest(request.url);
  if (!req || request.method !== 'GET') return notFound();
  try {
    const a = await call('plugins:asset', req.plugin, req.path) as { mime?: unknown; csp?: unknown; data?: unknown };
    if (typeof a?.mime !== 'string' || typeof a.csp !== 'string' || typeof a.data !== 'string') return notFound();
    return new Response(Buffer.from(a.data, 'base64'), {
      headers: { 'Content-Type': a.mime, 'Content-Security-Policy': a.csp, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
    });
  } catch {
    return notFound();
  }
}

export function handleModProtocol(call: EngineCall): void {
  protocol.handle(MOD_SCHEME, (request) => modResponse(request, call));
}

type FrameEvent = { isMainFrame?: boolean; url: string; frame?: { url: string } | null; initiator?: { url: string } | null; preventDefault(): void };

/**
 * Keeps each plugin frame on its own plugin's files (#4337): a frame that
 * tries to load anything else, by navigating or by a redirect, stays where it
 * is. The frame's content policy can't do this; a navigation isn't a fetch.
 */
export function guardModFrames(contents: Pick<WebContents, 'on'>): void {
  const guard = (event: FrameEvent) => {
    if (event.isMainFrame) return;
    if (!modNavigationAllowed(event.frame?.url, event.url, event.initiator?.url)) event.preventDefault();
  };
  contents.on('will-frame-navigate', guard as never);
  contents.on('will-redirect', guard as never);
}

type Point = { x: number; y: number };
type InputWindow = { contentOrigin: () => Point; zoom: () => number; now?: () => number };

/**
 * Remembers the person's last mouse press and Tab in a window, plugin frames
 * included: the page itself hears neither when they happen inside a frame, and
 * needs them to tell a click in a plugin's panel from the panel taking the
 * focus (`renderer/mods/focusGuard.ts`).
 */
export function watchFrameInput(contents: Pick<WebContents, 'on'>, win: InputWindow): () => FrameInputReport['last'] {
  const now = win.now ?? Date.now;
  let last: { kind: 'press' | 'tab'; at: number; x?: number; y?: number } | null = null;
  contents.on('before-mouse-event', ((_event: unknown, mouse: { type: string; globalX?: number; globalY?: number }) => {
    if (mouse.type !== 'mouseDown') return;
    // x and y count from the frame's own corner; the screen position says where in the window it was.
    const origin = win.contentOrigin(), zoom = win.zoom() || 1;
    const at = mouse.globalX === undefined || mouse.globalY === undefined ? {} : { x: (mouse.globalX - origin.x) / zoom, y: (mouse.globalY - origin.y) / zoom };
    last = { kind: 'press', at: now(), ...at };
  }) as never);
  contents.on('before-input-event', ((_event: unknown, input: { type: string; key: string }) => {
    if (input.type === 'keyDown' && input.key === 'Tab') last = { kind: 'tab', at: now() };
  }) as never);
  return () => {
    if (!last) return null;
    const { at, ...rest } = last;
    return { ...rest, age: now() - at };
  };
}

/** Which of the page's frames has the focus, in `window.frames` order; -1 when the page itself has it. */
export function focusedFrameIndex(contents: Pick<WebContents, 'mainFrame' | 'focusedFrame'>): number {
  let frame = contents.focusedFrame;
  while (frame?.parent && frame.parent !== contents.mainFrame) frame = frame.parent;
  return frame ? contents.mainFrame.frames.indexOf(frame) : -1;
}

/** Whether a permission request or check comes from a plugin frame. */
export function fromModFrame(requestingUrl: string | undefined): boolean {
  return typeof requestingUrl === 'string' && requestingUrl.startsWith(`${MOD_SCHEME}:`);
}

type PermissionSession = Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'>;

/**
 * A plugin frame gets no permission (#4337): camera, microphone, location,
 * notifications, clipboard and the rest are refused without asking. The
 * app's own pages keep what they had.
 */
export function guardModPermissions(session: PermissionSession): void {
  session.setPermissionRequestHandler((_contents, _permission, callback, details) => {
    callback(!fromModFrame((details as { requestingUrl?: string } | undefined)?.requestingUrl));
  });
  session.setPermissionCheckHandler((_contents, _permission, origin, details) => {
    return !fromModFrame((details as { requestingUrl?: string } | undefined)?.requestingUrl) && !fromModFrame(origin);
  });
}

