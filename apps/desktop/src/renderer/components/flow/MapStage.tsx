import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { tx } from '../../texts.js';
import { wheelZoom } from '../library/designCanvasView.js';
import { CAMERA, zoomBy, type Camera } from './flowLayout.js';

/**
 * The surface every map stands on: Automations, Fleet and its Allocation
 * (spec/automation/flow-map.md). It moves by dragging or the wheel, zooms with
 * Ctrl, a pinch or its buttons, and a press on nothing goes back out.
 */
export function MapStage({ camera, onCamera, fit, onOut, tools, children }: {
  camera: Camera | null;
  onCamera: (c: Camera | null) => void;
  /** The view when the person has not moved it. */
  fit: (size: { width: number; height: number }) => Camera;
  onOut: () => void;
  /** More buttons beside the zoom. */
  tools?: React.ReactNode;
  children: React.ReactNode;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 1100, height: 700 });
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
  const view = useMemo(() => camera ?? fit(size), [camera, fit, size]);
  const live = useRef({ view, onCamera });
  live.current = { view, onCamera };

  // A wheel moves the map and, with Ctrl or a pinch, zooms it. React's own wheel listener cannot stop the page.
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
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
    if (e.button !== 0) return;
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
    const dy = r.top < s.top + pad ? s.top + pad - r.top : r.bottom > s.bottom - pad ? s.bottom - pad - r.bottom : 0;
    if (dx || dy) onCamera({ ...view, x: view.x + dx, y: view.y + dy });
  };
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
      <div className="flow-world" data-far={view.z < CAMERA.far || undefined} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})`, '--flow-z': view.z } as React.CSSProperties}>{children}</div>
      <div className="flow-zoom" role="group" aria-label={tx('Zoom')} onPointerDown={(e) => e.stopPropagation()}>
        {tools}
        <button type="button" aria-label={tx('Zoom out')} onClick={() => zoomed(0.8)}>−</button>
        <button type="button" onClick={() => onCamera(null)}>{tx('Fit')}</button>
        <button type="button" aria-label={tx('Zoom in')} onClick={() => zoomed(1.25)}>+</button>
      </div>
    </div>
  );
}

/** Where a thing stands on the map. */
export const at = (x: number, y: number): React.CSSProperties => ({ transform: `translate(${Math.round(x)}px, ${Math.round(y)}px)` });
