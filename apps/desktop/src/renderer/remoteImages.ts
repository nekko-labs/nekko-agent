import React from 'react';
import type { RemoteImage } from '@nekko-agent/shared';

/**
 * Remote photos in chat. The renderer never points an <img> at a remote URL
 * (its CSP only allows `'self'` and `data:` images); the host fetches the
 * picture under public-only rules (`image:fetch`) and the chat mounts the
 * returned data URL. This module holds the renderer half: which URLs may load
 * without a click, a small cache, and a concurrency cap so a reply with a
 * dozen photos does not open a dozen connections at once.
 */

/** The http(s) URL a markdown image points at, or null for anything else. */
export function remoteImageUrl(src: string): string | null {
  if (!/^https?:\/\//i.test(src) || /[\s\x00-\x1f]/.test(src)) return null;
  try {
    const url = new URL(src);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

type EvidenceMessage = {
  role: string;
  content?: string;
  toolCalls?: ReadonlyArray<{ id: string; name: string; input?: unknown }>;
  toolResult?: { toolCallId?: string; output?: string };
};

/** Tools whose output is text from outside this computer (crates/nekkod/src/taint.rs `is_source`). */
function isSource(name: string | undefined): boolean {
  return name === 'fetch_url' || name === 'web_search' || name === 'browser' || !!name?.startsWith('mcp__');
}

/** Starts the message a watch wakes a chat with: the model wrote its prompt, not the user (crates/nekkod/src/watches.rs). */
const WAKE_MARK = '[Agent watch ';

/** Every string in a tool call's input. */
function words(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return value && typeof value === 'object' ? Object.values(value).flatMap(words) : [];
}

/** The address as the browser parses it, or as written. */
const parsed = (url: string): string => (URL.canParse(url) ? new URL(url).href : url);

/**
 * One spelling for text a tool may hand back escaped for JSON, HTML or a URL. Only for comparing:
 * it joins addresses that differ, which leaves the picture waiting for a click. Same rule as taint.rs `fold`.
 */
function fold(text: string): string {
  return text.replace(/\\u0026|&amp;|&#38;|&#x26;/gi, '&')
    .replace(/(?:%[0-9a-f]{2})+/gi, (run) => new TextDecoder().decode(Uint8Array.from(run.slice(1).split('%'), (h) => parseInt(h, 16))))
    .replace(/[\\/]+/g, '/').toLowerCase();
}

/** `text` without the punctuation that closes a sentence or a link around it. A loop: a pattern is slow on a long run of it. */
function trimEnd(text: string): string {
  let end = text.length;
  while (end && '.,;:!?)]}*\\'.includes(text[end - 1])) end--;
  return text.slice(0, end);
}

/** `output` without the addresses the call's own input carried: a search page repeats its query, an error its address. */
function withoutRepeats(output: string, input: unknown): string {
  const given = words(input);
  if (!given.length || !/https?:/i.test(output)) return output;
  const bare = given.flatMap((w) => w.split(/[\s"'<>`|()]+/)).map((w) => trimEnd(w).replace(/^[^/]*:\/\//, ''))
    .filter((w) => /[./]/.test(w));
  const own = fold([...given, ...bare.map((w) => parsed(`https://${w}`))].join('\n'));
  const repeats = (address: string) => [address, parsed(address)].some((form) => {
    const needle = fold(form).replace(/^https?:\//, '').replace(/\/$/, '');
    for (let at = own.indexOf(needle); needle && at >= 0; at = own.indexOf(needle, at + 1)) {
      if (/^[.,;:!?)\]}*/]*(?:[\s"'<>`|]|$)/.test(own.slice(at + needle.length))) return true;
    }
    return false;
  });
  return output.replace(/https?:(?:\\?\/){2}(?:(?!https?:)[^\s"'<>`|])+/gi, (address) => {
    const url = trimEnd(address);
    return repeats(url) ? address.slice(url.length) : address;
  });
}

/**
 * Text a chat has actually seen from outside the model: what its web and MCP
 * tools returned, and the user's own messages. A remote image whose URL
 * appears here loads by itself. One the model wrote out of nowhere waits for a
 * click: a URL invented by the model (or by a page that injected instructions)
 * can carry chat data in its query string, and loading it would send that data
 * to whoever owns the host. Output of a command or a file is not evidence: the
 * model can have written it itself.
 */
export function remoteImageEvidence(messages: ReadonlyArray<EvidenceMessage>): string {
  const parts: string[] = [];
  const calls = new Map<string, { name: string; input?: unknown }>();
  for (const m of messages) {
    for (const c of m.toolCalls ?? []) calls.set(c.id, c);
    const call = calls.get(m.toolResult?.toolCallId ?? '');
    if (m.toolResult?.output && isSource(call?.name)) {
      const output = withoutRepeats(m.toolResult.output, call?.input);
      parts.push(output);
      // JSON embedded in page data often escapes query separators.
      if (/\\u0026/i.test(output)) parts.push(output.replace(/\\u0026/gi, '&'));
    }
    if (m.role === 'user' && m.content && !m.content.startsWith(WAKE_MARK)) parts.push(m.content);
  }
  return parts.join('\n');
}

/** True when `url` appears verbatim (or HTML/JSON-escaped) in the evidence. */
export function urlSeenIn(evidence: string, url: string, written = url): boolean {
  if (!evidence) return false;
  // How the URL looks inside the text a tool returned: as written, HTML-escaped
  // in a page's markup, or JSON-escaped (every backslash and quote escaped by
  // JSON.stringify first, then the optional `\/` some encoders use for slashes).
  const json = JSON.stringify(written).slice(1, -1);
  const forms = new Set([written, url, written.split('&').join('&amp;'), json, json.split('/').join('\\/')]);
  for (const form of forms) if (form && evidence.includes(form)) return true;
  return false;
}

// Only canonical GitHub attachment IDs and the screenshot format from scripts/pr-media.mjs.
// No raw repository content, arbitrary releases, signed query strings or third-party hosts.
const githubAttachment = /^user-attachments[/]assets[/][a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const githubPrImage = /^[a-z0-9-]+[/][a-z0-9_.-]+[/]releases[/]download[/]pr-media(?:-[1-9][0-9]*)?[/]pr-[1-9][0-9]*-[a-z0-9_.-]+[.](?:png|jpe?g|gif|webp|avif)$/i;

/** The same decision for a reply card and the photo viewer, even without loaded history. */
export function canAutoLoadChatImage(evidence: string, url: string): boolean {
  const prefix = 'https://github.com/';
  if (url.startsWith(prefix)) {
    const path = url.slice(prefix.length);
    if (githubAttachment.test(path) || githubPrImage.test(path)) return true;
  }
  return urlSeenIn(evidence, url);
}

export interface ChatImageItem {
  /** A data URL already in hand (attachments, local files, fetched photos). */
  src?: string;
  /** The remote address, for fetching, "Copy link" and "Open original". */
  url?: string;
  alt?: string;
}

export interface ChatImagesApi {
  /** May this remote URL load without a click? */
  trusted: (url: string) => boolean;
  /** Open the full photo viewer on `index` of `items`. */
  open: (items: ChatImageItem[], index: number) => void;
  /** The image right-click menu. */
  menu: (e: React.MouseEvent, item: ChatImageItem) => void;
}

/** Provided by the chat pane; absent elsewhere (file viewer, tests), where remote images stay click-to-load. */
export const ChatImages = React.createContext<ChatImagesApi | null>(null);

/** Markdown document previews use their own preference, not chat URL provenance. */
export const PreviewImageAutoload = React.createContext<boolean | null>(null);

// --- fetch cache ---

/** Fetches allowed at once, across every chat. */
export const REMOTE_IMAGE_CONCURRENCY = 4;
/** Fetched images kept in memory (data URLs, so a bounded number). */
export const REMOTE_IMAGE_CACHE = 60;

type Fetcher = (url: string) => Promise<RemoteImage>;
// Retain at most 32 MiB of source images, not 60 arbitrarily large photos.
// Queued and active reads are not LRU entries: eviction must not start a second fetch.
const MAX_CACHED_BYTES = 32 * 1024 * 1024;
const cache = new Map<string, RemoteImage>();
const inFlight = new Map<string, Promise<RemoteImage>>();
let cachedBytes = 0;

function forget(url: string) {
  const image = cache.get(url);
  if (image) cachedBytes -= image.bytes;
  cache.delete(url);
}
const waiting: Array<() => void> = [];
let active = 0;
let fetcher: Fetcher = (url) => window.nekko.fetchRemoteImage(url);

/** Test seam: swap the host call and clear the cache. */
export function setRemoteImageFetcher(next: Fetcher | null): void {
  fetcher = next ?? ((url) => window.nekko.fetchRemoteImage(url));
  cache.clear();
  cachedBytes = 0;
  inFlight.clear();
}

async function slot<T>(run: () => Promise<T>): Promise<T> {
  if (active >= REMOTE_IMAGE_CONCURRENCY) await new Promise<void>((resolve) => waiting.push(resolve));
  active += 1;
  try {
    return await run();
  } finally {
    active -= 1;
    waiting.shift()?.();
  }
}

/** The fetched image for `url`, shared by every card and the viewer. Failures are not cached, so Retry works. */
export function loadRemoteImage(url: string): Promise<RemoteImage> {
  const hit = cache.get(url);
  if (hit) {
    // Refresh its place in the LRU order.
    cache.delete(url);
    cache.set(url, hit);
    return Promise.resolve(hit);
  }
  const existing = inFlight.get(url);
  if (existing) return existing;
  const fetch = fetcher;
  const pending = slot(() => fetch(url));
  inFlight.set(url, pending);
  void pending.then((image) => {
    if (inFlight.get(url) !== pending) return;
    inFlight.delete(url);
    if (!Number.isSafeInteger(image.bytes) || image.bytes <= 0 || image.bytes > MAX_CACHED_BYTES) return;
    cache.set(url, image);
    cachedBytes += image.bytes;
    while (cache.size > REMOTE_IMAGE_CACHE || cachedBytes > MAX_CACHED_BYTES) forget(cache.keys().next().value!);
  }, () => { if (inFlight.get(url) === pending) inFlight.delete(url); });
  return pending;
}

export type RemoteImageState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; image: RemoteImage }
  | { status: 'error'; message: string };

/** Load `url` once enabled. Return controls to retry and report a renderer decode failure. */
export function useRemoteImage(url: string | null, enabled: boolean): [RemoteImageState, () => void, () => void] {
  const [state, setState] = React.useState<RemoteImageState>({ status: 'idle' });
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    if (!url || !enabled) { setState({ status: 'idle' }); return; }
    let live = true;
    setState({ status: 'loading' });
    loadRemoteImage(url).then(
      (image) => { if (live) setState({ status: 'ready', image }); },
      (e: unknown) => { if (live) setState({ status: 'error', message: errorText(e) }); },
    );
    return () => { live = false; };
  }, [url, enabled, attempt]);
  const retry = React.useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((n) => n + 1);
  }, []);
  const decodeFailed = React.useCallback(() => {
    if (!url || state.status !== 'ready') return;
    // Evict only the bytes this element failed to decode; a newer fetch may already be cached.
    if (cache.get(url) === state.image) forget(url);
    setState({ status: 'error', message: 'Could not decode the image.' });
  }, [url, state]);
  return [enabled ? state : { status: 'idle' }, retry, decodeFailed];
}

/** The host's reason, without the IPC wrapper's prefix. */
function errorText(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  return raw.replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^(?:Remote)?ImageError:\s*/, '').replace(/^Error:\s*/, '') || 'Could not load the image.';
}

/** True once the element has come within a screen of the viewport. */
export function useNearViewport<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = React.useRef<T>(null);
  const [near, setNear] = React.useState(false);
  React.useEffect(() => {
    if (near) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') { setNear(true); return; }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setNear(true); io.disconnect(); }
    }, { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  return [ref, near];
}

/** A short, readable name for a remote image: its host. */
export function imageHost(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

/** The file name to save a remote image under. */
export function imageFileName(url: string | undefined, mime: string): string {
  const ext = (/^image\/([a-z0-9]+)/i.exec(mime)?.[1] ?? 'png').replace('jpeg', 'jpg');
  let base = '';
  try { base = decodeURIComponent(new URL(url ?? '').pathname.split('/').pop() ?? ''); } catch { /* not a URL */ }
  base = base.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  return `${base || 'nekko-agent-image'}.${ext}`;
}
