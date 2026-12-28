import React from 'react';
import { RemoteOutput } from './RemoteOutput.js';
import { useAwayChat } from '../chatPlace.js';
import { computerIdOf, isServableHtml, type FileContent } from '@nekko-agent/shared';
import { LOCAL_IMAGE_EXT } from '../localImages.js';
import { LocalImageCard } from './LocalImageCard.js';
import type { ChatArtifact } from '../chatArtifacts.js';
import { mainCheckoutPath } from '../artifactPaths.js';
import { fileListed, locateFile, locateMovedFile, type ListDir } from '../locateFile.js';
import { artifactKind } from '../artifactsIndex.js';
import { useStore } from '../store.js';
import { MarkdownSandbox, safeHref } from './Markdown.js';
import { isolatedDocument, SERVED_PREVIEW_SANDBOX } from './ArtifactPreview.js';
import { useDevLink, useServedAlive } from '../servedPreviewHooks.js';
import { pageUnderFolder, restartRequest, staticFallbackPath, startProgress, type DevLinkPhase } from '../previewLiveness.js';
import { ContextAction, ContextMenu } from './ContextMenu.js';
import { CopyLinkButton, useArtifactMenu } from './ArtifactLinkMenu.js';
import { ChatArtifactFooter, DownloadArtifactButton, OpenArtifactButton } from './ChatArtifactFooter.js';
import { DocumentSheet } from './DocumentSheet.js';
import { thumbnailKind } from './library/thumbnailCache.js';
import { tx } from '../texts.js';

const HTML_EXT = /\.html?$/i;
/** The page is laid out at a desktop size, then scaled down to the card. */
export const THUMB_VIEWPORT = { width: 1280, height: 800 };
/** Above this the card stays plain: a thumbnail is not worth parsing a page this big. */
export const THUMB_MAX_CHARS = 1_000_000;

/** What a read of the page gives the card: its source to draw, or why not. */
export function htmlThumbnail(file: FileContent): { source: string } | { note: string } {
  if (file.binary) return { note: 'Preview unavailable' };
  if (file.truncated || file.content.length > THUMB_MAX_CHARS) return { note: 'Too large to preview here' };
  if (!file.content.trim()) return { note: 'Empty page' };
  return { source: file.content };
}

/** Where a worktree file lives once its worktree is gone: old path (lower-cased) to the main checkout's. Per app run. */
const moves = new Map<string, Promise<string | null>>();

/** The main-checkout path for a file that is gone from its removed git worktree, else null. Listings only. */
export function followMovedFile(path: string, listDir: (path: string) => Promise<Array<{ name: string }>>): Promise<string | null> {
  const to = mainCheckoutPath(path);
  if (!to) return Promise.resolve(null);
  const key = path.toLowerCase();
  let found = moves.get(key);
  if (!found) {
    const has = async (p: string) => {
      const slash = p.lastIndexOf('/');
      try {
        const listed = await listDir(p.slice(0, slash));
        return Array.isArray(listed) ? listed.some((e) => String(e?.name ?? '').toLowerCase() === p.slice(slash + 1).toLowerCase()) : null;
      } catch { return false; }
    };
    found = (async () => ((await has(path.replaceAll('\\', '/'))) === false && (await has(to)) ? to : null))();
    moves.set(key, found);
    // Only a move is remembered: a worktree still there may be removed later in the run.
    void found.then((to) => { if (!to) moves.delete(key); });
  }
  return found;
}

/** Card files checked so far: a found move is kept for the run, "it's there" or "nowhere" for a minute. */
const located = new Map<string, { at: number; to: Promise<string | null> }>();
const RECHECK_MS = 60_000;

/**
 * Where a card's file is when it is not where the reply's link says (#3212): followed out of a removed
 * worktree, or found by name in a designs folder nearby (a design named by its bare name resolves to the
 * chat folder). Null when the file is there, or nowhere. Listings only.
 */
export function locateCardFile(path: string, listDir: ListDir, now = Date.now()): Promise<string | null> {
  const key = path.toLowerCase();
  const hit = located.get(key);
  if (hit && now - hit.at < RECHECK_MS) return hit.to;
  const to = (async () => ((await fileListed(path, listDir)) === false ? locateMovedFile(path, listDir) : null))();
  located.set(key, { at: now, to });
  void to.then((found) => { if (found) located.set(key, { at: Infinity, to }); });
  return to;
}

/** Named-only card files checked so far: listed or not, rechecked after a minute (a chat may make the file later). */
const presence = new Map<string, { at: number; listed: Promise<boolean | null> }>();

/**
 * Whether a file the reply only named (`icon.svg` in a code span) is where the path points: true, false,
 * or null when the path has no folder to list. Listings only, at most once a minute per file.
 */
export function cardFileListed(path: string, listDir: ListDir, now = Date.now()): Promise<boolean | null> {
  const key = path.toLowerCase();
  const hit = presence.get(key);
  if (hit && now - hit.at < RECHECK_MS) return hit.listed;
  const listed = fileListed(path, listDir);
  presence.set(key, { at: now, listed });
  return listed;
}

/** Named-only card files known to be there (lower-cased paths). Until then the card waits, and a missing file never gets one. */
const present = new Set<string>();

/** Moves found so far (old path, lower-cased, to new), and the cards waiting to hear of one. */
const followed = new Map<string, string>();
const listeners = new Set<() => void>();
let followedVersion = 0;
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const version = () => followedVersion;

/**
 * The cards' files, each followed to where it is now when it isn't where the reply said: out of a
 * removed worktree, or into the designs folder a bare design name meant (#3212).
 */
function useFollowMoved(artifacts: ChatArtifact[], sandbox: boolean): ChatArtifact[] {
  React.useSyncExternalStore(subscribe, version, version);
  const key = artifacts.filter((a) => !a.live).map((a) => a.path).join('\n');
  React.useEffect(() => {
    const listDir = typeof window === 'undefined' ? undefined : window.nekko?.listDir;
    if (!key || sandbox || !listDir) return;
    const changed = () => { followedVersion++; for (const listener of listeners) listener(); };
    for (const path of key.split('\n')) {
      void locateCardFile(path, (dir) => listDir(dir)).then((to) => {
        if (!to || followed.get(path.toLowerCase()) === to) return;
        followed.set(path.toLowerCase(), to);
        changed();
      });
    }
    for (const a of artifacts) {
      if (!a.named || a.live) continue;
      void cardFileListed(a.path, (dir) => listDir(dir)).then((listed) => {
        const k = a.path.toLowerCase();
        if (listed === true && !present.has(k)) { present.add(k); changed(); }
        else if (listed !== true && present.delete(k)) changed();
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is the artifacts' identity
  }, [key, sandbox]);
  if (!key || sandbox) return artifacts.filter((a) => !a.named);
  return artifacts.flatMap((a) => {
    const to = followed.get(a.path.toLowerCase());
    if (to) return [{ ...a, path: to }];
    // A path the reply only talked about gets a card once the file is found there.
    return a.named && !present.has(a.path.toLowerCase()) ? [] : [a];
  });
}

export function ChatArtifacts({ artifacts: named, sessionId, knownPaths, working, basePath }: {
  artifacts: ChatArtifact[]; sessionId: string;
  /** Files the chat's tools named: where a stopped dev server's page may be served from instead. */
  knownPaths?: readonly string[];
  /** The chat is running a turn (a restart it was asked for is under way). */
  working?: boolean;
  /** The chat's folder: where a stopped dev server's page is looked for when the chat never touched its file. */
  basePath?: string;
}) {
  const sandbox = React.useContext(MarkdownSandbox);
  const remote = useAwayChat(sessionId);
  const local = useFollowMoved(remote ? [] : named, sandbox);
  const artifacts = remote ? named : local;
  if (!artifacts.length) return null;
  // Columns of cards at most 320 px wide, not one card across the whole transcript.
  return <div className="chat-artifact-grid my-2 grid" aria-label="Response artifacts">
    {artifacts.map(artifact => artifact.live
      ? <LivePreviewCard key={artifact.path} artifact={artifact} sessionId={sessionId} knownPaths={knownPaths} working={working} basePath={basePath} />
      : remote
      ? sandbox ? null : <RemoteOutput key={sessionId + ':' + artifact.path} path={artifact.path} sessionId={sessionId} card={artifact} />
      : LOCAL_IMAGE_EXT.test(artifact.path)
      ? <LocalImageCard key={artifact.path} src={artifact.path} title={artifact.title} sessionId={sessionId} />
      : HTML_EXT.test(artifact.path)
      ? <HtmlRenderingCard key={artifact.path} artifact={artifact} sessionId={sessionId} />
      : thumbnailKind(artifact.path) === 'document'
      ? <DocumentCard key={artifact.path} artifact={artifact} sessionId={sessionId} />
      : <FileCard key={artifact.path} artifact={artifact} sessionId={sessionId} sandbox={sandbox} />)}
  </div>;
}

/** True once the box is within 200 px of the viewport, and from then on: a card reads or serves nothing before that. */
function useNearViewport(box: React.RefObject<HTMLDivElement | null>, off: boolean): boolean {
  const [near, setNear] = React.useState(false);
  React.useEffect(() => {
    if (off || near) return;
    const el = box.current;
    if (!el || typeof IntersectionObserver === 'undefined') { setNear(true); return; }
    const io = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) { setNear(true); io.disconnect(); } }, { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [box, off, near]);
  return near;
}

/** A Markdown or text file: the same card as a page, with the top of the document on a sheet of paper. */
export function DocumentCard({ artifact, sessionId }: { artifact: ChatArtifact; sessionId: string }) {
  const sandbox = React.useContext(MarkdownSandbox);
  const box = React.useRef<HTMLDivElement>(null);
  const near = useNearViewport(box, sandbox);
  const [read, setRead] = React.useState<{ path: string; content?: string; note?: string } | null>(null);
  const { path } = artifact;
  React.useEffect(() => {
    if (sandbox || !near) return;
    let active = true;
    void window.nekko.readFile(path, { kept: true }).then(
      (file) => { if (active) setRead({ path, ...(file.binary ? {} : { content: file.content.slice(0, 24_000) }) }); },
      () => { if (active) setRead({ path, note: tx('Could not read the file') }); });
    return () => { active = false; };
  }, [path, sandbox, near]);
  const current = !sandbox && read?.path === path ? read : null;
  const note = sandbox ? tx('Host file previews are unavailable in Sandbox') : current ? current.note ?? tx('Preview unavailable') : near ? tx('Loading…') : '';
  return <FileCard artifact={artifact} sessionId={sessionId} sandbox={sandbox}
    preview={<div ref={box}><DocumentSheet path={path} content={current?.content} note={note} /></div>} />;
}

/** Any other file a reply links to: opens beside the chat; Copy link and a right-click menu carry its link. */
function FileCard({ artifact, sessionId, sandbox, preview }: { artifact: ChatArtifact; sessionId: string; sandbox: boolean; preview?: React.ReactNode }) {
  const { path, title, filename } = artifact;
  const { onContextMenu, menu } = useArtifactMenu(sandbox ? null : path);
  const open = () => { if (!sandbox) useStore.getState().openFilePane(path, sessionId); };
  return <div className={`artifact-card w-full min-w-0${preview ? ' overflow-hidden' : ''}`} onContextMenu={onContextMenu}
    onClick={sandbox ? undefined : open} style={{ cursor: sandbox ? 'default' : 'pointer' }}>
    {preview}
    <ChatArtifactFooter title={title} filename={filename} copySource={sandbox ? undefined : { path }} chip={filename.split('.').at(-1)} actions={<>
      {!sandbox && <CopyLinkButton path={path} className="artifact-card-action inline-flex min-h-7 items-center gap-1 px-2 text-xs" icon={false} />}
      <span className="flex items-center gap-2">
        <OpenArtifactButton filename={filename} disabled={sandbox} onOpen={open} />
        {!sandbox && <DownloadArtifactButton path={path} filename={filename} read={() => window.nekko.readFile(path, { copy: true })} />}
      </span>
    </>} />
    {menu}
  </div>;
}

/**
 * A page a reply links to, shown small and always interactive. Once the card
 * nears the viewport the page is served with its folder, the same way the file
 * pane and Library run a page: an opaque-origin sandbox with scripts, no app
 * bridge and no network. It is laid out at a desktop size, scaled to the card,
 * and takes clicks, typing and scrolling like the page itself. Where it cannot
 * be served (no preview server, or the host refuses), the page's text is read
 * and drawn still in a `sandbox=""` frame with no script, network or input,
 * and the picture opens the file pane. In Sandbox nothing on the host is read
 * and the card stays plain.
 */
export function HtmlRenderingCard({ artifact, sessionId }: { artifact: ChatArtifact; sessionId: string }) {
  const sandbox = React.useContext(MarkdownSandbox);
  const box = React.useRef<HTMLDivElement>(null);
  const near = useNearViewport(box, sandbox);
  const [thumb, setThumb] = React.useState<{ path: string; source?: string; note?: string } | null>(null);
  const [served, setServed] = React.useState<{ path: string; url: string; id: string } | null>(null);
  // The path that could not be served: the card falls back to the still picture for it.
  const [failed, setFailed] = React.useState<string | null>(null);
  // Bumped when the preview server lets the page go: the card serves it again (#4740).
  const [epoch, setEpoch] = React.useState(0);
  const frame = React.useRef<HTMLIFrameElement>(null);
  const path = artifact.path;
  const design = artifactKind(path) === 'design';
  const servable = isServableHtml(path) && typeof window !== 'undefined' && !!window.nekko?.serveHtmlPreview;
  const still = !servable || failed === path;

  // The page runs: served offline with its folder, released when the card goes.
  React.useEffect(() => {
    if (sandbox || !near || !servable) return;
    let active = true;
    let id = '';
    const release = (served: string) => { void window.nekko.releaseHtmlPreview?.(served).catch(() => {}); };
    window.nekko.serveHtmlPreview!(path, { internet: false }).then(s => {
      if (!s?.url) throw new Error('not served');
      if (!active) { release(s.id); return; }
      id = s.id;
      setServed({ path, url: s.url, id: s.id });
    }).catch(() => { if (active) setFailed(path); });
    return () => { active = false; if (id) release(id); };
  }, [path, sandbox, near, servable, epoch]);
  useServedAlive(served?.path === path ? served.id : null, () => setEpoch((n) => n + 1));

  // Only a page that cannot run is read, to draw it still.
  React.useEffect(() => {
    if (sandbox || !near || !still) return;
    let active = true;
    void window.nekko.readFile(path, { kept: true }).then(file => {
      if (active) setThumb({ path, ...htmlThumbnail(file) });
    }).catch(() => { if (active) setThumb({ path, note: tx('Could not read the page') }); });
    return () => { active = false; };
  }, [path, sandbox, near, still]);

  const current = !sandbox && still && thumb?.path === path ? thumb : null;
  const source = current?.source;
  const live = !sandbox && !still && served?.path === path ? served.url : '';

  // Scale the desktop-sized page to the card's width, whatever the card's width.
  React.useEffect(() => {
    const el = box.current;
    if ((!source && !live) || !el) return;
    const fit = () => { if (frame.current) frame.current.style.transform = `scale(${el.clientWidth / THUMB_VIEWPORT.width})`; };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [source, live]);

  const { onContextMenu, menu } = useArtifactMenu(sandbox ? null : path);
  const open = () => { if (!sandbox) useStore.getState().openFilePane(path, sessionId); };
  const note = sandbox ? 'Host file previews are unavailable in Sandbox' : current?.note ?? (near ? 'Loading preview…' : '');
  const frameStyle = { width: THUMB_VIEWPORT.width, height: THUMB_VIEWPORT.height, transformOrigin: '0 0' };

  // A click anywhere on the card opens the page beside the chat (#3212); keyboard users have the Open button.
  return <div className="artifact-card artifact-render-card flex w-full min-w-0 flex-col overflow-hidden" role="group" aria-label={`${artifact.title}, HTML page`} data-render-card
    onContextMenu={onContextMenu} onClick={sandbox ? undefined : open} style={{ cursor: sandbox ? 'default' : 'pointer' }}>
    {live
      // The running page plays in the card but takes no clicks, so a click on it opens the page.
      ? <div ref={box} className="artifact-render-thumb relative h-[200px] w-full overflow-hidden" data-render-thumb data-render-live>
        <iframe ref={frame} title={artifact.title} src={live} sandbox={SERVED_PREVIEW_SANDBOX} referrerPolicy="no-referrer" tabIndex={-1}
          className="absolute left-0 top-0 border-0 bg-white" style={{ ...frameStyle, pointerEvents: 'none' }} />
      </div>
      : <div ref={box} className="artifact-render-thumb relative h-[200px] w-full overflow-hidden" data-render-thumb aria-hidden>
        {source
          ? <iframe ref={frame} title={`${artifact.title} thumbnail`} sandbox="" referrerPolicy="no-referrer" tabIndex={-1} loading="lazy"
            srcDoc={isolatedDocument(source)}
            className="absolute left-0 top-0 border-0 bg-white"
            style={{ ...frameStyle, pointerEvents: 'none' }} />
          : <span className="flex h-full items-center justify-center px-4 text-center text-xs text-ink-soft">{note}</span>}
      </div>}
    <ChatArtifactFooter title={artifact.title} filename={artifact.filename} copySource={sandbox ? undefined : { path }} chip={artifact.filename.split('.').at(-1)} actions={<>
      {!sandbox && <CopyLinkButton path={path} className="artifact-card-action inline-flex min-h-7 items-center gap-1 px-2 text-xs" />}
      {design && <button type="button" className="artifact-card-action min-h-7 whitespace-nowrap px-2 text-xs disabled:opacity-50" disabled={sandbox} data-open-in-library
        title={sandbox ? 'Host file previews are unavailable in Sandbox' : `Open ${path} in Library, full screen`}
        onClick={(e) => { e.stopPropagation(); if (!sandbox) useStore.getState().openInLibrary(path, sessionId); }}>Open in Library</button>}
      <span className="flex items-center gap-2">
        <OpenArtifactButton filename={artifact.filename} disabled={sandbox} onOpen={open} />
        {!sandbox && <DownloadArtifactButton path={path} filename={artifact.filename} read={() => window.nekko.readFile(path, { copy: true })} />}
      </span>
    </>} />
    {menu}
  </div>;
}

/**
 * A preview server on this machine (`http://localhost:5173/pricing`). Opens in
 * the user's browser like any web link; the app never fetches it, so there is
 * no thumbnail.
 *
 * The agent's dev server stops with the chat (Stop, archive, quit), but the
 * link stays in the transcript, so the card checks that something still
 * answers (#4740). When nothing does: a page in the chat that the link names is
 * served by the app instead; otherwise the card says so and offers to ask
 * Nekko to start it again, then shows where that stands until it answers.
 */
export function LivePreviewCard({ artifact, sessionId, knownPaths, working, basePath }: { artifact: ChatArtifact; sessionId?: string; knownPaths?: readonly string[]; working?: boolean; basePath?: string }) {
  const live = artifact.live!;
  const sandbox = React.useContext(MarkdownSandbox);
  const href = safeHref(live.url);
  const { phase, recheck, asked } = useDevLink(live.url, !!href && !sandbox && !!sessionId);
  const [at, setAt] = React.useState<{ x: number; y: number } | null>(null);
  const [saved, setSaved] = React.useState<string | null>(null);
  if (!href) return null;
  if (phase === 'down' || phase === 'starting' || phase === 'gave-up') {
    const fallback = staticFallbackPath(live, knownPaths ?? []);
    if (fallback && sessionId && !computerIdOf(sessionId)) {
      return <HtmlRenderingCard artifact={{ path: fallback, title: artifact.title, filename: fallback.split(/[\\/]/).at(-1) ?? fallback }} sessionId={sessionId} />;
    }
    // The page may still be saved somewhere (another worktree, git): looked for on a click, never while rendering (#4465).
    const page = basePath && !computerIdOf(sessionId) ? pageUnderFolder(live) : null;
    const openSaved = page && basePath ? async () => {
      const listDir = (dir: string) => window.nekko.listDir(dir);
      const wanted = `${basePath.replaceAll('\\', '/').replace(/\/+$/, '')}/${page}`;
      if ((await fileListed(wanted, listDir)) !== false) { useStore.getState().openInLibrary(wanted, sessionId); return; }
      const out = await locateFile(wanted, listDir, window.nekko.locateInRepo);
      if (out.found) useStore.getState().openInLibrary(wanted, sessionId);
      else setSaved(out.notFound.checked);
    } : undefined;
    if (sessionId) return <StoppedPreviewCard artifact={artifact} phase={phase} working={!!working} saved={saved} onOpenSaved={openSaved} onAsk={() => {
      useStore.setState({ composerInbox: { sessionId, text: restartRequest(live.url), run: true } });
      asked();
    }} onCheck={recheck} />;
  }
  return <><a href={href} target="_blank" rel="noreferrer"
    className="artifact-card group flex w-full min-w-0 items-center gap-3 px-3 py-2 text-left no-underline"
    title={`Open ${live.url} in your browser`} data-live-preview data-live-phase={phase}
    onContextMenu={(e) => { e.preventDefault(); setAt({ x: e.clientX, y: e.clientY }); }}>
    <span className="artifact-card-chip flex h-9 w-9 shrink-0 items-center justify-center" aria-hidden>
      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="14" rx="2" /><path d="M8 21h8M12 18v3" /><circle cx="12" cy="11" r="2.5" fill="currentColor" stroke="none" /></svg>
    </span>
    <span className="min-w-0 flex-1">
      <span className="block truncate text-sm font-medium text-ink">{artifact.title}</span>
      <span className="block truncate text-2xs text-ink-soft"><span className="artifact-live-label font-semibold">Live preview</span> · <span className="font-mono">{live.host}</span>{live.route}</span>
    </span>
    <span className="artifact-card-open shrink-0 text-xs">Open in browser ↗</span>
  </a>
  {at && <ContextMenu x={at.x} y={at.y} onClose={() => setAt(null)}>
    <ContextAction onClick={() => { setAt(null); void navigator.clipboard.writeText(href); useStore.getState().pushToast('success', tx('Link copied.')); }}>{tx('Copy link')}</ContextAction>
  </ContextMenu>}</>;
}

/** The dev server a reply linked to is not running: say so, and bring it back through the chat. */
export function StoppedPreviewCard({ artifact, phase, working, onAsk, onCheck, onOpenSaved, saved }: {
  artifact: ChatArtifact; phase: DevLinkPhase; working: boolean; onAsk: () => void; onCheck: () => void;
  /** Looks for the page the link names among the repo's worktrees and git, and opens it. Only offered when the link names a page. */
  onOpenSaved?: () => void;
  /** What was checked when that found nothing. */
  saved?: string | null;
}) {
  const live = artifact.live!;
  const starting = phase === 'starting';
  const progress = startProgress(phase, working);
  return <div className="artifact-card flex w-full min-w-0 flex-col gap-2 px-3 py-2" role="group" aria-label={tx('{title}, preview server stopped', { title: artifact.title })}
    data-live-preview data-live-phase={phase} data-live-stopped>
    <div className="flex min-w-0 items-center gap-3">
      <span className="artifact-card-chip flex h-9 w-9 shrink-0 items-center justify-center" aria-hidden>
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="14" rx="2" /><path d="M8 21h8M12 18v3" /></svg>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-ink">{artifact.title}</span>
        <span className="block truncate text-2xs text-ink-soft">
          {starting ? tx('Starting the preview server…') : phase === 'gave-up' ? tx('The server did not come back') : tx('The preview server stopped')}
          {' · '}<span className="font-mono">{live.host}</span>{live.route}
        </span>
      </span>
    </div>
      {!starting && <div className="flex flex-wrap items-center gap-2 pl-12">
        {onOpenSaved && <button type="button" className="btn btn-ghost text-xs" onClick={onOpenSaved} data-live-open-saved>{tx('Open the saved page')}</button>}
        <button type="button" className="btn btn-ghost text-xs" onClick={onCheck} data-live-check>{tx('Check again')}</button>
        <button type="button" className="btn btn-primary text-xs" onClick={onAsk} data-live-restart>{tx('Ask Nekko to start it again')}</button>
      </div>}
    {saved && <p className="pl-12 text-2xs text-ink-faint" role="status" data-live-saved-missing>{tx('No saved copy of that page.')} {saved}</p>}
    {starting && <div className="flex flex-col gap-1" role="status" data-live-progress>
      <div className="h-1 w-full overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-label={tx('Starting the preview server')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent}>
        <div className="h-full rounded-full bg-accent" style={{ width: `${progress.percent}%`, transition: 'width var(--dur-slow) var(--ease-out)' }} />
      </div>
      <ol className="flex flex-wrap gap-x-3 text-2xs text-ink-faint">
        {progress.steps.map((step) => <li key={step.label} data-step-state={step.state} className={step.state === 'current' ? 'text-ink-soft' : ''}>
          {step.state === 'done' ? '✓ ' : ''}{step.label}
        </li>)}
      </ol>
    </div>}
  </div>;
}
