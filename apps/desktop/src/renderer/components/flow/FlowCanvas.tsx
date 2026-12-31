import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ConnectorIcon } from '../../connectorIcons.js';
import { reducedMotion, reducedMotionQuery } from '../../motion.js';
import { usePaneVisible } from '../../paneVisibility.js';
import { tx } from '../../texts.js';
import { useDocumentVisible } from '../../visibleInterval.js';
import { ComputerArt } from '../fleet/ComputerArt.js';
import { wheelZoom } from '../library/designCanvasView.js';
import { CAMERA, cameraFor, zoomBy, type Camera, type FlowLayout, type Fold, type Wire } from './flowLayout.js';
import { appName, STATES, type FlowComputer, type FlowItem, type FlowPage, type FlowPerson, type FlowState, type Stop, type Tags } from './flowModel.js';
import { KindIcon, StateWord, StopGlyph, StopWords, Strip } from './flowParts.js';

/** What both drawings of the map, wide and narrow, are given. */
export interface FlowViewProps {
  page: FlowPage;
  layout: FlowLayout;
  people: ReadonlyMap<string, FlowPerson>;
  computers: ReadonlyMap<string, FlowComputer>;
  tags: Tags;
  scoped: boolean;
  step: string | null;
  onTag: <K extends keyof Tags>(kind: K, value: NonNullable<Tags[K]>) => void;
  onItem: (item: FlowItem) => void;
  onStep: (stop: Stop, item: FlowItem) => void;
  onOut: () => void;
  /** What is said in the open line, and the buttons under it. */
  note: React.ReactNode;
  /** The stop it is said under. */
  noteAfter: number;
  actions: React.ReactNode;
  onNoteHeight: (h: number) => void;
}

/** More lines than this are still drawn, without anything travelling on them. */
const DOTS_MAX = 40;

function useMoves(): boolean {
  const [still, setStill] = useState(reducedMotion);
  useEffect(() => {
    const q = reducedMotionQuery(), on = () => setStill(q.matches);
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);
  const shown = useDocumentVisible(), pane = usePaneVisible();
  return !still && shown && pane;
}

export function Wires({ wires, hover }: { wires: readonly Wire[]; hover: string | null }) {
  const moves = useMoves();
  return (
    <svg className="flow-wires" aria-hidden="true">
      {wires.map((w) => <path key={w.key} d={w.d} data-kind={w.kind} data-look={w.look} data-hover={(hover && w.look !== 'lit' && w.ends.includes(hover)) || undefined} data-wire={w.key}
        style={{ d: `path("${w.d}")`, ...(w.width ? { strokeWidth: w.width } : {}) } as React.CSSProperties} />)}
      {moves && wires.filter((w) => w.run).slice(0, DOTS_MAX).flatMap((w) => [0, 1].map((n) => (
        <circle key={`${w.key}:${n}`} r="2.6" data-look={w.look}><animateMotion dur="2.8s" begin={`${n * -1.4}s`} repeatCount="indefinite" path={w.d} /></circle>
      )))}
    </svg>
  );
}

const count = (items: readonly FlowItem[], s: FlowState) => items.filter((i) => i.state === s).length;
export function FoldWords({ fold }: { fold: Fold }) {
  const said = (['needs', 'running', 'waiting'] as const).filter((s) => count(fold.items, s));
  return <span className="flow-meta">
    {said.length ? said.map((s) => <StateWord key={s} state={s}>{count(fold.items, s)} {tx(STATES[s])}</StateWord>) : <span>{fold.items.length === 1 ? tx('1 automation') : tx('{n} automations', { n: fold.items.length })}</span>}
  </span>;
}

/** The measured height of what is said in the line, so the stops below make room for it. */
export function Measured({ onHeight, children, className, style }: { onHeight: (h: number) => void; children: React.ReactNode; className?: string; style?: React.CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => onHeight(el.offsetHeight);
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const seen = new ResizeObserver(read);
    seen.observe(el);
    return () => { seen.disconnect(); onHeight(0); };
  }, [onHeight]);
  return <div ref={ref} className={className} style={style}>{children}</div>;
}

const at = (x: number, y: number): React.CSSProperties => ({ transform: `translate(${Math.round(x)}px, ${Math.round(y)}px)` });
const minis = (fold: Fold, computers: ReadonlyMap<string, FlowComputer>) => fold.computers.slice(0, 6).flatMap((id) => { const c = computers.get(id); return c ? [<ComputerArt key={id} kind={c.kind} state={c.art} width={30} />] : []; });
export { minis };

export function FlowCanvas(props: FlowViewProps & { camera: Camera | null; onCamera: (c: Camera | null) => void }) {
  const { page, layout, people, computers, tags, scoped, step, onTag, onItem, onStep, onOut, note, actions, onNoteHeight, camera, onCamera } = props;
  const stage = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 1100, height: 700 });
  const [hover, setHover] = useState<string | null>(null);
  const [held, setHeld] = useState(false);
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const read = () => { if (el.clientWidth && el.clientHeight) setSize((s) => (s.width === el.clientWidth && s.height === el.clientHeight ? s : { width: el.clientWidth, height: el.clientHeight })); };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const seen = new ResizeObserver(read);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  const view = useMemo(() => camera ?? cameraFor(layout, size), [camera, layout, size]);
  const live = useRef({ view, onCamera });
  live.current = { view, onCamera };

  // A wheel moves the map and, with Ctrl or a pinch, zooms it. React's own wheel listener cannot stop the page.
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      // A long text inside a bubble scrolls by itself first.
      const inner = (e.target as Element).closest?.('textarea, pre, .overflow-y-auto');
      if (inner && !e.ctrlKey && !e.metaKey && inner.scrollHeight > inner.clientHeight) return;
      e.preventDefault();
      const v = live.current.view, r = el.getBoundingClientRect();
      setHeld(true);
      clearTimeout(settle.current);
      settle.current = setTimeout(() => setHeld(false), 140);
      live.current.onCamera(e.ctrlKey || e.metaKey ? zoomBy(v, wheelZoom(e.deltaY * (e.deltaMode ? 20 : 2.4)), { x: e.clientX - r.left, y: e.clientY - r.top }) : { ...v, x: v.x - e.deltaX, y: v.y - e.deltaY });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => { el.removeEventListener('wheel', wheel); clearTimeout(settle.current); };
  }, []);

  // Dragging moves the map from anywhere on it; a press that did not move is a click.
  const drag = useRef<{ id: number; x: number; y: number; from: Camera; on: boolean } | null>(null);
  const dragged = useRef(false);
  /** What a press started on: the map may move under it before it is let go, and the click then lands on the background. */
  const pressed = useRef<HTMLElement | null>(null);
  const down = (e: React.PointerEvent) => {
    dragged.current = false;
    pressed.current = (e.target as Element).closest('button');
    if (e.button !== 0 || (e.target as Element).closest('.flow-say, .flow-actions, input, textarea')) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: view, on: false };
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.on && Math.hypot(dx, dy) < 5) return;
    if (!d.on) { d.on = true; setHeld(true); stage.current?.setPointerCapture?.(e.pointerId); }
    onCamera({ z: d.from.z, x: d.from.x + dx, y: d.from.y + dy });
  };
  const up = () => { if (drag.current?.on) { dragged.current = true; setHeld(false); } drag.current = null; };

  /** Tabbing to something out of view brings it in; the browser's own scroll would shift the map under its lines. */
  const focused = (e: React.FocusEvent) => {
    const el = stage.current, t = e.target as HTMLElement;
    if (!el) return;
    el.scrollLeft = 0; el.scrollTop = 0;
    if (!t.matches(':focus-visible')) return;
    const s = el.getBoundingClientRect(), r = t.getBoundingClientRect(), pad = 40;
    const dx = r.left < s.left + pad ? s.left + pad - r.left : r.right > s.right - pad ? s.right - pad - r.right : 0;
    const dy = r.top < s.top + pad ? s.top + pad - r.top : r.bottom > s.bottom - 110 ? s.bottom - 110 - r.bottom : 0;
    if (dx || dy) onCamera({ ...view, x: view.x + dx, y: view.y + dy });
  };

  const hoverOn = (key: string) => ({ onPointerEnter: () => setHover(key), onPointerLeave: () => setHover((h) => (h === key ? null : h)) });
  const rowOf = useMemo(() => new Map(layout.rows.map((r) => [r.item, r])), [layout]);
  const litIn = (f: (i: FlowItem) => boolean) => layout.rows.some((r) => r.lit && f(r.item));
  const dim = (on: boolean) => (scoped && !on ? '' : undefined);
  const zoomed = (f: number) => onCamera(zoomBy(view, f, { x: size.width / 2, y: size.height / 2 }));

  return (
    <div ref={stage} className="flow-stage" data-held={held || undefined} data-flow-canvas onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onFocus={focused}
      onClickCapture={(e) => { if (dragged.current) { dragged.current = false; e.stopPropagation(); e.preventDefault(); } }}
      onClick={(e) => {
        const on = pressed.current;
        pressed.current = null;
        if (e.target !== e.currentTarget && !(e.target as Element).classList.contains('flow-world')) return;
        if (on) { if (on.isConnected) on.click(); } else onOut();
      }}
      style={{ backgroundPosition: `${view.x}px ${view.y}px` }}>
      <div className="flow-world" data-far={view.z < CAMERA.far || undefined} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})`, '--flow-z': view.z } as React.CSSProperties}>
        <Wires wires={layout.wires} hover={scoped ? null : hover} />
        {layout.people.map((p) => {
          const who = people.get(p.id);
          return <button key={p.id} type="button" className="flow-node flow-person" style={at(p.x, p.y)} title={who?.title} data-dim={dim(litIn((i) => i.person === p.id))} aria-pressed={tags.person === p.id} data-flow-person={p.id}
            onClick={() => onTag('person', p.id)} {...hoverOn(`p:${p.id}`)}>{who?.name}</button>;
        })}
        {layout.folds.map((f) => (
          <button key={f.person} type="button" className="flow-node flow-fold" style={at(f.x, f.y)} title={people.get(f.person)?.title} data-dim={dim(litIn((i) => i.person === f.person))} data-flow-fold={f.person}
            onClick={() => onTag('person', f.person)} {...hoverOn(`p:${f.person}`)}>
            <b>{people.get(f.person)?.name}</b><span className="flow-minis">{minis(f, computers)}{f.computers.length > 6 && <small>+{f.computers.length - 6}</small>}</span><FoldWords fold={f} />
          </button>
        ))}
        {layout.computers.map((p) => {
          const c = computers.get(p.id);
          return c && <button key={p.id} type="button" className="flow-node flow-computer" style={at(p.x, p.y)} data-dim={dim(litIn((i) => i.computer === p.id) || tags.computer === p.id)} aria-pressed={tags.computer === p.id} data-flow-computer={p.id}
            onClick={() => onTag('computer', p.id)} {...hoverOn(`c:${p.id}`)}>
            <ComputerArt kind={c.kind} state={c.art} width={62} /><b dir="auto">{c.name}</b>{c.note && <small>{c.note}</small>}
          </button>;
        })}
        {layout.rows.filter((r) => !r.folded).map((r) => {
          const { item } = r, tall = page === 'automations' && !r.open;
          return <React.Fragment key={item.key}>
            <button type="button" className="flow-node flow-row" style={{ ...at(r.x, r.y), width: r.w }} data-open={r.open || undefined} data-dim={dim(r.lit)} aria-expanded={item.kind === 'agent' ? undefined : r.open} data-flow-item={item.key} onClick={() => onItem(item)} {...hoverOn(`i:${item.key}`)}>
              <KindIcon kind={item.kind} />
              <span className="flow-row-words">
                <span className="flow-row-name"><b dir="auto">{item.title}</b>{!tall && !r.open && item.state !== 'ready' && <StateWord state={item.state} />}</span>
                {tall && <Strip stops={item.stops} />}
                {(tall || r.open) && <span className="flow-meta"><StateWord state={item.state}>{item.note}</StateWord>{tall && item.next && <span className="flow-next">{item.next}</span>}</span>}
              </span>
            </button>
            {r.open && item.stops.map((s, n) => {
              const inner = <><span className="flow-stop-mark"><StopGlyph stop={s} size={18} /></span><StopWords stop={s} /></>;
              const same = { className: 'flow-node flow-stop', style: { ...at(r.x - 5, r.stops[n].y), width: r.w }, 'data-role': s.role, 'data-did': s.did, 'data-change': s.change, 'data-flow-stop': s.key };
              return item.remote || item.runner ? <div key={s.key} {...same}>{inner}</div>
                : <button key={s.key} type="button" {...same} aria-pressed={step === s.key} onClick={() => onStep(s, item)}>{inner}</button>;
            })}
            {r.open && r.note && <Measured className="flow-node flow-note" style={at(r.x - 9, r.note.y)} onHeight={onNoteHeight}>{note}</Measured>}
            {r.open && <div className="flow-node flow-actions" style={at(r.x + 16, r.y + r.h - 46)}>{actions}</div>}
          </React.Fragment>;
        })}
        {layout.apps.map((a) => {
          const on = tags.app === a.id, users = a.users.filter((i) => rowOf.get(i)?.lit), who = new Set(users.map((i) => i.person)).size;
          return <button key={a.id} type="button" className="flow-node flow-app" style={at(a.x, a.y)} data-dim={dim(users.length > 0)} aria-pressed={on} data-flow-app={a.id} onClick={() => onTag('app', a.id)} {...hoverOn(`a:${a.id}`)}>
            <span aria-hidden="true"><ConnectorIcon kind={a.id as never} size={28} /></span><b>{appName(a.id)}</b>
            {on && <small>{who > 1 ? tx('{n} here, {people} people', { n: users.length, people: who }) : tx('{n} here', { n: users.length })}</small>}
          </button>;
        })}
      </div>
      <div className="flow-zoom" role="group" aria-label={tx('Zoom')} onPointerDown={(e) => e.stopPropagation()}>
        <button type="button" aria-label={tx('Zoom out')} onClick={() => zoomed(0.8)}>−</button>
        <button type="button" onClick={() => onCamera(null)}>{tx('Fit')}</button>
        <button type="button" aria-label={tx('Zoom in')} onClick={() => zoomed(1.25)}>+</button>
      </div>
    </div>
  );
}
