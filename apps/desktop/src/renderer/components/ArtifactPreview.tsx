import React, { useEffect, useId, useRef, useState } from 'react';
import { DiagramThemePicker, type DiagramTheme } from './DiagramThemePicker.js';
import '../../../../../vendor/mermaid/diagram-themes.js';
import { createPortal } from 'react-dom';
import { isServableHtml, type HtmlPreviewServed, type PreviewTextEdit } from '@nekko-agent/shared';
import { windowChrome } from '../chrome.js';
import { readPreviewTextEdit } from './htmlTextEdit.js';
import { LinesSkeleton } from './Skeleton.js';
import { useServedAlive } from '../servedPreviewHooks.js';
import { tx, useTexts } from '../texts.js';

/** Untrusted documents get an opaque origin, no app bridge, and no network. */
export function isolatedDocument(source: string): string {
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'"><meta name="referrer" content="no-referrer">${source}`;
}

/**
 * The sandbox a served page gets: scripts, forms (the server's policy stops
 * them submitting anywhere) and alerts, but no `allow-same-origin`, so the
 * page's origin is opaque and it can reach no cookie, storage or API of the
 * app, even on the same host. No popups and no top navigation either.
 */
export const SERVED_PREVIEW_SANDBOX = 'allow-scripts allow-forms allow-modals';

function ViewportSelect({ width, onChange }: { width: string; onChange: (width: string) => void }) {
  return <select aria-label={tx('Preview viewport')} className="input w-auto" value={width} onChange={(e) => onChange(e.target.value)}>
    <option value="100%">{tx('Fit|to the window')}</option><option value="375px">{tx('Phone · 375')}</option><option value="768px">{tx('Tablet · 768')}</option><option value="1280px">{tx('Desktop · 1280')}</option>
  </select>;
}

/**
 * An HTML preview. Given the page's `path` and a host that can serve it, the
 * page runs live with its own folder (`ServedPreview`); otherwise its text is
 * drawn in a scriptless, network-less frame (`StaticPreview`).
 */
type PreviewProps = {
  /** A generated concept or an output already read from the user's other computer. No filesystem access. */
  sourceOnly?: boolean;
  /** Shared content starts inert and never gets folder access, even after opting in. */
  external?: boolean;
  staticNote?: string;
  source: string;
  title?: string;
  path?: string;
  /** Offer Edit text: a piece of text clicked and changed in the running page comes here. */
  onTextEdit?: (edit: PreviewTextEdit) => void;
  /** Reload the served page when this changes (a save that reached the disk), instead of whenever `source` does. */
  reloadKey?: string | number;
};

export function ArtifactPreview(props: PreviewProps) {
  return <PreviewSession key={JSON.stringify([props.path, props.title, props.external, props.sourceOnly])} {...props} />;
}

function PreviewSession({ source, title = tx('Design preview'), path, onTextEdit, reloadKey, sourceOnly, external, staticNote }: PreviewProps) {
  useTexts();
  const [stopped, setStopped] = useState(!!external || !!staticNote);
  const [generation, reload] = useState(0);
  const html = !!sourceOnly || (!!path && isServableHtml(path));
  const available = html && typeof window !== 'undefined' && !!window.nekko?.serveHtmlPreview;
  if (!available || stopped) {
    const note = !available && html ? tx('Interactive isolation is unavailable here. Showing a static preview.')
      : staticNote || (external ? tx('Scripts are off for this shared or attached file.') : undefined);
    return <StaticPreview source={source} title={title} note={note} onRun={available ? () => setStopped(false) : undefined} />;
  }
  const bytesOnly = sourceOnly || external;
  return <ServedPreview key={generation} path={bytesOnly ? '' : path!} source={source} title={title}
    onTextEdit={bytesOnly ? undefined : onTextEdit} reloadKey={bytesOnly ? undefined : reloadKey}
    onStop={() => setStopped(true)} onReload={() => reload(n => n + 1)} />;
}

export function PreviewActions({ onStop, onReload }: { onStop: () => void; onReload: () => void }) {
  return <div className="flex items-center gap-1">
    <button type="button" className="btn btn-ghost" onClick={onReload} data-preview-reload>{tx('Reload')}</button>
    <details className="relative">
      <summary aria-label={tx('Preview options')} className="btn btn-ghost cursor-pointer list-none">•••</summary>
      <div className="absolute right-0 z-20 mt-1 w-max rounded-lg bg-surface p-1 shadow-(--shadow-float)">
        <button type="button" className="btn btn-ghost" onClick={onStop} data-preview-stop>{tx('Static preview')}</button>
      </div>
    </details>
  </div>;
}

/**
 * A local .html page live, served with its folder by the host so its own
 * stylesheets, scripts, images and fonts load. The network stays off until
 * "Load from internet" is switched on for this preview (https and wss only);
 * opening another file turns it off again. If the host refuses or can't
 * serve the page, the scriptless preview shows with the reason.
 */
function ServedPreview({ path, source, title, onTextEdit, reloadKey, onStop, onReload }: {
  onStop: () => void; onReload: () => void;
  path: string; source: string; title: string; onTextEdit?: (edit: PreviewTextEdit) => void; reloadKey?: string | number;
}) {
  const [width, setWidth] = useState('100%');
  const [internet, setInternet] = useState(false);
  // Edit text: the page is served again with the editor script, and its changes come back here.
  const [editing, setEditing] = useState(false);
  const [served, setServed] = useState<HtmlPreviewServed | null>(null);
  const [failed, setFailed] = useState('');
  // Bumped when the preview server lets the page go: it is served again (#4740).
  const [epoch, setEpoch] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const report = useRef(onTextEdit);
  report.current = onTextEdit;
  const canEdit = !!onTextEdit;
  useEffect(() => {
    if (!editing) return;
    // Only this frame's own page is heard, and only a well-formed text change is taken from it.
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const edit = readPreviewTextEdit(e.data);
      if (edit) report.current?.(edit);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [editing]);
  // Every reload asks the server again (#3210): a page it let go of (it keeps a bounded set) comes back on
  // the next save instead of a blank frame. The frame on screen stays until the new address arrives.
  const reload = reloadKey !== undefined ? String(reloadKey) : `${source.length}:${hashText(source)}`;
  // Disk pages reload on save; a source-only page has no save or folder.
  const copy = path ? undefined : source;
  const shownFor = useRef('');
  useEffect(() => {
    let live = true;
    let id = '';
    const release = (served: string) => { void window.nekko.releaseHtmlPreview?.(served).catch(() => {}); };
    const page = `${path}\n${internet}\n${editing && canEdit}`;
    if (shownFor.current !== page) { shownFor.current = page; setServed(null); }
    setFailed('');
    const timer = setTimeout(() => {
      live = false;
      setFailed(tx('The isolated preview did not start in time.'));
    }, 15000);
    const options = copy === undefined ? { internet, edit: editing && canEdit } : { internet: false, source: copy };
    Promise.resolve().then(() => window.nekko.serveHtmlPreview!(path, options)).then((s) => {
      if (!s?.url) throw new Error(tx('Nothing here can serve the page.'));
      if (!live) { release(s.id); return; }
      id = s.id;
      setServed(s);
    }).catch((e) => { if (live) setFailed(e instanceof Error && e.message || tx('The page could not be served.')); })
      .finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); live = false; if (id) release(id); };
  }, [path, internet, editing, canEdit, reload, epoch, copy]);
  useServedAlive(served?.id ?? null, () => setEpoch((n) => n + 1));
  if (failed) return <StaticPreview onRun={onReload} source={source} title={title} note={`${failed} ${tx('Showing it without its files or scripts.')}`} />;
  return <div className="flex h-full min-h-96 flex-col gap-2 p-3" data-served-preview>
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <strong>{title}</strong>
      <ViewportSelect width={width} onChange={setWidth} />
      {path ? <button type="button" className="ctl-toggle text-2xs" aria-pressed={internet} onClick={() => setInternet((on) => !on)} data-preview-internet
        title={internet ? 'This page may load from the internet (https only). Click to block it again.' : 'Only files in this page’s folder load. Click to let it load from the internet too.'}>
        <span className="ctl-dot" /> {tx('Load from internet')}
      </button> : <span className="text-ink-soft">{tx('Isolated · network blocked')}</span>}
      <PreviewActions onStop={onStop} onReload={onReload} />
      {canEdit && (
        <button type="button" className="ctl-toggle text-2xs" aria-pressed={editing} onClick={() => setEditing((on) => !on)} data-preview-edit
          title={editing ? tx('Stop editing text in the page') : tx('Click any piece of text in the page to change it; Enter saves it to the file, Escape cancels')}>
          <span className="ctl-dot" /> {tx('Edit text')}
        </button>
      )}
      {editing && <span className="text-2xs text-ink-faint" data-preview-edit-hint>{tx('Click text to change it · Enter saves · Esc cancels')}</span>}
    </div>
    <div className="min-h-96 flex-1 overflow-auto rounded-lg bg-surface-2">
      {served
        // A saved edit reloads the frame from disk: `reloadKey` says when the save landed, else a change of `source` does,
        // and each reload is served at a fresh address.
        ? <iframe ref={frame} key={served.url} title={title} src={served.url} sandbox={SERVED_PREVIEW_SANDBOX}
            referrerPolicy="no-referrer" style={{ width, height: '100%', minHeight: 480, border: 0, background: 'white' }} />
        : <LinesSkeleton label={tx('Loading the preview')} />}
    </div>
  </div>;
}

/** A cheap, stable fingerprint of the page text, to reload the frame when it changes. */
function hashText(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
  return h;
}

/** The page's text in a scriptless frame with no network and no app bridge. */
function StaticPreview({ source, title, note, onRun }: { source: string; title: string; note?: string; onRun?: () => void }) {
  const [width, setWidth] = useState('100%');
  const [error, setError] = useState('');
  const openInteractive = async () => {
    const bridge = (window as unknown as { nekkoPreview?: { open: (source: string) => Promise<void> } }).nekkoPreview;
    if (!bridge) { setError(tx('Interactive isolated previews require the desktop app. Static preview remains available.')); return; }
    try { await bridge.open(source); setError(''); } catch (e) { setError((e as Error).message); }
  };
  return <div className="flex h-full min-h-96 flex-col gap-2 p-3">
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <strong>{title}</strong>
      <ViewportSelect width={width} onChange={setWidth} />
      <button className="chip chip-action" onClick={onRun ?? openInteractive}>{tx('Open interactive preview')}</button>
      <span className="text-ink-faint">{tx('Static preview · scripts off')}</span>
    </div>
    {(note || error) && <p role="status" className="text-xs text-ink-soft">{error || note}</p>}
    <div className="min-h-96 flex-1 overflow-auto rounded-lg border border-line bg-surface-2">
      <iframe title={title} sandbox="" referrerPolicy="no-referrer"
        srcDoc={isolatedDocument(source)} style={{ width, height: '100%', minHeight: 480, border: 0, background: 'white' }} />
    </div>
  </div>;
}

let mermaidQueue: Promise<unknown> = Promise.resolve();

/**
 * The rendered SVG wrapped in a page that fits it to its frame. Scriptless:
 * a `srcdoc` frame inherits the renderer's CSP, which allows no inline script,
 * so zoom and pan in the full window are done from outside by transforming
 * the frame element itself (see `ZoomFrame`). Every diagram frame therefore
 * stays `sandbox=""` with no network and no bridge.
 */
export function diagramDocument(svg: string, theme = diagramTheme(), canvas = false, appearance: DiagramTheme = 'Smart'): string {
  const safe = (value: string, fallback: string) => /^#[0-9a-f]{3,8}$/i.test(value) ? value : fallback;
  const backdrop = canvas
    ? `background-color:${safe(theme.background, '#16161c')};background-image:radial-gradient(circle,color-mix(in srgb,${safe(theme.line, '#8a8a97')} 25%,transparent) .75px,transparent .85px);background-size:18px 18px`
    : 'background:transparent';
  const styled = globalThis.nekkoDiagramTheme(svg, appearance, theme.dark, theme.accent, theme.secondary);
  // Match the embedding page's color scheme so Chromium doesn't paint a white backing in dark chats.
  const style = `<style>html{color-scheme:light dark}html,body{margin:0;height:100%;overflow:hidden}body{${backdrop}}#w{height:100%;display:flex;align-items:center;justify-content:center}#w svg{max-width:100%;max-height:100%;height:auto;width:auto;background:transparent!important}</style>`;
  return isolatedDocument(`${style}<div id="w">${styled}</div>`);
}

/** Zoom limits for the full-window diagram. */
const ZOOM_MIN = 0.2;
const ZOOM_MAX = 8;

/**
 * A sandboxed frame the user can zoom with the wheel and drag to pan. The
 * frame ignores pointer events so the wrapper gets them all; the frame is
 * moved and scaled as one element, which keeps the untrusted document inert.
 */
export function ZoomFrame({ srcDoc, title }: { srcDoc: string; title: string }) {
  const wrap = React.useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ z: 1, x: 0, y: 0 });
  const drag = React.useRef<{ dx: number; dy: number } | null>(null);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    // React registers wheel as passive at the root, so preventDefault (keeping
    // the chat behind from scrolling) needs a listener of our own.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      setView((v) => ({ ...v, z: Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v.z * (e.deltaY < 0 ? 1.1 : 1 / 1.1))) }));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);
  return (
    <div
      ref={wrap}
      data-zoom-frame
      className="relative min-h-0 flex-1 overflow-hidden diagram-canvas"
      style={{ cursor: drag.current ? 'grabbing' : 'grab', touchAction: 'none' }}
      onPointerDown={(e) => { drag.current = { dx: e.clientX - view.x, dy: e.clientY - view.y }; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => { const d = drag.current; if (d) setView((v) => ({ ...v, x: e.clientX - d.dx, y: e.clientY - d.dy })); }}
      onPointerUp={() => { drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
      onDoubleClick={() => setView({ z: 1, x: 0, y: 0 })}
    >
      <iframe
        title={title}
        sandbox=""
        srcDoc={srcDoc}
        className="absolute inset-0 h-full w-full border-0 bg-transparent"
        style={{ pointerEvents: 'none', transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})`, transformOrigin: 'center center' }}
      />
      <span className="pointer-events-none absolute bottom-2 right-3 rounded-md bg-black/50 px-2 py-0.5 font-mono text-2xs text-white" aria-live="polite">{Math.round(view.z * 100)}%</span>
    </div>
  );
}

/** Only app theme colors, never diagram source, enter Mermaid's theme CSS. */
function diagramTheme() {
  const root = typeof document === 'undefined' ? null : document.documentElement;
  const css = root ? getComputedStyle(root) : null;
  const color = (token: string, fallback: string) => {
    const value = css?.getPropertyValue(token).trim() ?? '';
    return /^#[0-9a-f]{3,8}$/i.test(value) ? value : fallback;
  };
  const line = color('--ink-faint', '#8a8a97');
  return { background: color('--surface', '#16161c'), foreground: color('--ink', '#eceaf3'),
    secondary: color('--surface-2', '#202027'), line,
    accent: color('--accent', line), dark: root?.dataset.theme !== 'light' };
}

// Only read the root dimensions, never mount untrusted SVG in the chat.
export function diagramSize(svg: string): React.CSSProperties {
  const box = /^<svg\b[^>]*\bviewBox="([^"]+)"/.exec(svg.trim())?.[1].trim().split(/[\s,]+/).map(Number);
  if (!box || box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0) return { height: 320 };
  const [, , width, height] = box;
  return { aspectRatio: width + ' / ' + height, maxWidth: width, maxHeight: 'max(320px, 75vh)' };
}

/**
 * A fenced ```mermaid block drawn inline. Hover shows an Expand button that
 * opens the same drawing in a full-window overlay with zoom and pan, so a
 * sequence diagram with twenty lifelines is readable without leaving the chat.
 */
export function MermaidDiagram({ code, canvas = false }: { code: string; canvas?: boolean }) {
  useTexts();
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [svg, setSvg] = useState('');
  const [error, setError] = useState('');
  const [full, setFull] = useState(false);
  const [copied, setCopied] = useState(false);
  const [theme, setTheme] = useState(diagramTheme);
  const [appearance, setAppearance] = useState<DiagramTheme>('Smart');
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(diagramTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-preset', 'style', 'class'] });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let live = true;
    setSvg(''); setError('');
    if (code.length > 30_000) { setError(tx('Diagram exceeds the 30 KB preview limit.')); return; }
    mermaidQueue = mermaidQueue.catch(() => {}).then(async () => {
      if (!live) return;
      try {
        const { default: mermaid } = await import('mermaid');
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', maxTextSize: 30_000, suppressErrorRendering: true,
          theme: 'base', themeVariables: { darkMode: theme.dark, background: theme.background,
            primaryColor: theme.secondary, primaryTextColor: theme.foreground, primaryBorderColor: theme.line,
            secondaryColor: theme.background, tertiaryColor: theme.secondary,
            lineColor: theme.line, textColor: theme.foreground, mainBkg: theme.secondary,
            nodeBorder: theme.line, clusterBkg: theme.background, clusterBorder: theme.line,
            edgeLabelBackground: theme.background, titleColor: theme.foreground,
            actorBkg: theme.secondary, actorBorder: theme.line, actorTextColor: theme.foreground,
            signalColor: theme.foreground, signalTextColor: theme.foreground,
            noteBkgColor: theme.secondary, noteTextColor: theme.foreground, noteBorderColor: theme.line,
          } });
        const result = await mermaid.render(`diagram${id}`, code);
        if (live) setSvg(result.svg);
      } catch { if (live) setError(tx('Diagram could not be rendered. Check the Mermaid source below.')); }
    });
    return () => { live = false; };
  }, [code, id, theme]);
  useEffect(() => {
    if (!full) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setFull(false); } };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [full]);
  const copy = () => {
    navigator.clipboard?.writeText(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); });
  };
  const toolbarButton = 'rounded-md border border-line px-2 py-0.5 text-2xs text-ink-faint hover:text-ink';
  return <div className={`group/diagram relative my-2 p-3${canvas ? ' rounded-xl diagram-canvas diagram-card' : ''}`} data-mermaid-diagram>
    {error ? <p role="status" className="text-xs text-ink-soft">{error}</p> : svg
      ? <>
          <iframe title={tx('Mermaid diagram')} sandbox="" srcDoc={diagramDocument(svg, theme, canvas, appearance)} style={diagramSize(svg)} className="mx-auto block w-full border-0 bg-transparent" />
          <div className="absolute right-4 top-4 flex gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/diagram:opacity-100 [@media(hover:none)]:opacity-100">
            <DiagramThemePicker value={appearance} onChange={setAppearance} />
            <button type="button" className={toolbarButton} style={{ background: 'var(--surface)' }} onClick={copy} title={tx('Copy Mermaid source')}>{copied ? tx('✓ copied') : tx('Copy')}</button>
            <button type="button" className={toolbarButton} style={{ background: 'var(--surface)' }} onClick={() => setFull(true)} title={tx('Open the diagram in a full window')} data-mermaid-expand>{tx('Expand')}</button>
          </div>
        </>
      : <p className="text-xs text-ink-faint">{tx('Rendering diagram…')}</p>}
    <details><summary className="cursor-pointer text-xs">{tx('Mermaid source')}</summary><pre className="overflow-auto text-xs">{code}</pre></details>
    {full && svg && typeof document !== 'undefined' && createPortal(
      <div
        className="fixed inset-0 z-[120] flex flex-col bg-black/70 p-2 backdrop-blur-sm sm:p-5"
        // The native caption band changes height in CSS pixels with page zoom.
        style={windowChrome ? { paddingTop: `calc(env(titlebar-area-height, ${windowChrome.titleBarHeight}px) + 8px)` } : undefined}
        role="dialog" aria-modal="true" aria-label={tx('Diagram, full window')} data-mermaid-fullscreen onClick={() => setFull(false)}
      >
        <div className="card flex min-h-0 flex-1 flex-col overflow-hidden p-0 shadow-(--shadow-float)" onClick={(e) => e.stopPropagation()}>
          <div className="flex flex-wrap items-center gap-2 p-2 text-xs sm:px-5">
            <strong className="text-sm">{tx('Diagram')}</strong>
            <span className="order-last basis-full text-ink-faint sm:order-none sm:basis-auto">{tx('Scroll to zoom · drag to pan · double-click to reset')}</span>
            <div className="ml-auto flex shrink-0 items-center gap-2 whitespace-nowrap">
              <DiagramThemePicker value={appearance} onChange={setAppearance} />
              <button type="button" className="btn btn-ghost" onClick={copy}>{copied ? tx('✓ copied') : tx('Copy source')}</button>
              <button type="button" className="btn btn-outline" onClick={() => setFull(false)} aria-label={tx('Close full window')} title={tx('Close (Esc)')}>{tx('Close')}</button>
            </div>
          </div>
          <ZoomFrame title={tx('Mermaid diagram, full window')} srcDoc={diagramDocument(svg, theme, true, appearance)} />
        </div>
      </div>,
      document.body,
    )}
  </div>;
}
