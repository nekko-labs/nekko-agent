import { protocol, type Session, type WebContents } from 'electron';
import type { FrameInputReport } from '../windowChrome.js';
import { guardFrames } from './frameGuard.js';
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

/**
 * Starts every script a plugin's frame loads. The content policy doesn't cover
 * a peer connection, so without this a page could reach a host its plugin was
 * never given. That policy allows no script but the plugin's own files, so
 * nothing in the frame, or in a page it writes inside itself, runs before this.
 */
const NO_PEERS = 'delete window.RTCPeerConnection;delete window.webkitRTCPeerConnection;';
const STRICT = /^(?:\s|\/\/[^\n]*\n|\/\*(?:[^*]|\*(?!\/))*\*\/)*(?:'use strict'|"use strict")/;

/** On the file's first line, so its line numbers stay; a `'use strict'` that would no longer come first is said again. */
function scriptBody(file: Buffer): Buffer {
  const strict = STRICT.test(file.subarray(0, 4096).toString('utf8'));
  return Buffer.concat([Buffer.from(`${strict ? "'use strict';" : ''}${NO_PEERS}`), file]);
}

const notFound = () => new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });

/** The response for one frame request. */
export async function modResponse(request: { url: string; method: string }, call: EngineCall): Promise<Response> {
  const req = modRequest(request.url);
  if (!req || request.method !== 'GET') return notFound();
  try {
    const a = await call('plugins:asset', req.plugin, req.path) as { mime?: unknown; csp?: unknown; data?: unknown };
    if (typeof a?.mime !== 'string' || typeof a.csp !== 'string' || typeof a.data !== 'string') return notFound();
    const file = Buffer.from(a.data, 'base64');
    return new Response(new Uint8Array(a.mime.startsWith('text/javascript') ? scriptBody(file) : file), {
      headers: { 'Content-Type': a.mime, 'Content-Security-Policy': a.csp, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
    });
  } catch {
    return notFound();
  }
}

export function handleModProtocol(call: EngineCall): void {
  protocol.handle(MOD_SCHEME, (request) => modResponse(request, call));
}

/**
 * Keeps each plugin frame on its own plugin's files (#4337): a frame that
 * tries to load anything else, by navigating or by a redirect, stays where it
 * is. The frame's content policy can't do this; a navigation isn't a fetch.
 */
export function guardModFrames(contents: Pick<WebContents, 'on'>): void {
  guardFrames(contents, (nav) => modNavigationAllowed(nav.from, nav.to, nav.initiator));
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

type PermissionSession = Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'>;

/** What the app's own page uses: the voice and QR camera, the clipboard, notifications and full screen. */
const APP_PERMISSIONS = new Set(['media', 'clipboard-read', 'clipboard-sanitized-write', 'notifications', 'fullscreen']);

/**
 * Only the app's own page, in one of its windows, gets a permission. The
 * default session is shared with the Browser pane's sites, plugin frames
 * (#4337) and previews: all of them are refused without asking, the
 * `openExternal` that would start another program included.
 */
export function guardPermissions(session: PermissionSession, isAppPage: (contents: Pick<WebContents, 'id'>, url: string) => boolean): void {
  const allowed = (contents: WebContents | null, permission: string, details: { requestingUrl?: string; isMainFrame?: boolean } | undefined) =>
    !!contents && APP_PERMISSIONS.has(permission) && details?.isMainFrame !== false && isAppPage(contents, details?.requestingUrl ?? '');
  session.setPermissionRequestHandler((contents, permission, callback, details) => callback(allowed(contents, permission, details as never)));
  session.setPermissionCheckHandler((contents, permission, _origin, details) => allowed(contents, permission, details as never));
}
