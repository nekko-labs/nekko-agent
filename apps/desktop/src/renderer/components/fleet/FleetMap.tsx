import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Customizations } from '@nekko-agent/shared';
import { tx, useTexts } from '../../texts.js';
import { BOX, faded, partsOf, type ArtState, type Ink, type Kind } from './fleetArt.js';
import { CELL, centred, fitAll, layoutFleet, neighbour, opening, panTo, spotAt, zoomBy, type Layout, type Size, type Spot, type View } from './mapLayout.js';

/**
 * Every computer of the fleet on one canvas (#5856). Each kind, state and size
 * is drawn once and stamped, so thousands redraw within a frame. The canvas is
 * for looking and picking; the panel beside it and the Computers tab say the
 * same in words, and the arrow keys move from computer to computer.
 */
export interface MapComputer {
  id: string;
  name: string;
  kind: Kind;
  state: ArtState;
  /** Someone is using it. */
  person?: boolean;
  /** What it is doing, in words: its work, or its status. */
  word: string;
  /** Work held for it. */
  waiting: number;
  /** Greyed while others are picked out. */
  dim?: boolean;
}
const INKS: readonly (Ink | 'ink' | 'line' | 'warning-text')[] = ['surface-2', 'paper', 'ink-faint', 'ink-soft', 'accent', 'success', 'warning', 'fleet-tint', 'ink', 'line', 'warning-text'];
const kindWord = (k: Kind) => ({ laptop: tx('Laptops'), pc: tx('Desktops'), server: tx('Servers'), vm: tx('VMs') })[k];
const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

class Board {
  layout: Layout = { spots: [], groups: [], w: 1, h: 1, few: true };
  view: View = { z: 1, x: 0, y: 0 };
  size: Size = { w: 0, h: 0 };
  computers = new Map<string, MapComputer>();
  chosen: string | null = null;
  hover: string | null = null;
  private g: CanvasRenderingContext2D | null;
  private ink = {} as Record<(typeof INKS)[number], string>;
  private font = 'sans-serif';
  private stamps = new Map<string, HTMLCanvasElement>();
  private dpr = 1;
  private frame = 0;
  private moving = 0;

  constructor(private canvas: HTMLCanvasElement) { this.g = canvas.getContext('2d'); }

  /** Read the theme's colours; the stamps drawn with the old ones go. */
  theme() {
    const probe = this.canvas.parentElement!.appendChild(document.createElement('i'));
    for (const k of INKS) { probe.style.color = `var(--${k})`; this.ink[k] = getComputedStyle(probe).color; }
    this.font = getComputedStyle(probe).fontFamily;
    probe.remove();
    this.stamps.clear();
    this.draw();
  }

  resize(w: number, h: number) {
    this.size = { w, h };
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.stamps.clear();
  }

  place(list: readonly MapComputer[], reopen: boolean) {
    this.layout = layoutFleet(list, this.size);
    if (reopen) this.view = opening(this.layout, this.size);
  }

  look(v: View) { cancelAnimationFrame(this.moving); this.view = panTo(v, this.layout, this.size); this.draw(); }

  go(to: Spot, z: number) {
    const a = this.view, b = centred(to, z, this.size), { w, h } = this.size;
    if (still()) return this.look(b);
    cancelAnimationFrame(this.moving);
    const cx = (w / 2 - a.x) / a.z, cy = (h / 2 - a.y) / a.z, start = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, Math.max(0, (now - start) / 400)), e = 1 - (1 - p) ** 3;
      this.view = centred({ id: '', x: cx + (to.x - cx) * e, y: cy + (to.y - cy) * e }, a.z * (z / a.z) ** e, this.size);
      this.paint();
      if (p < 1) this.moving = requestAnimationFrame(step);
    };
    this.moving = requestAnimationFrame(step);
  }

  /** Bring a chosen computer into view, close enough to read. */
  show(id: string) {
    const s = this.layout.spots.find((x) => x.id === id);
    if (!s) return;
    const x = s.x * this.view.z + this.view.x, y = s.y * this.view.z + this.view.y;
    if (this.view.z * CELL.w < 112) this.go(s, 1);
    else if (x < 50 || x > this.size.w - 50 || y < 50 || y > this.size.h - 50) this.go(s, this.view.z);
    else this.draw();
  }

  draw() { if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.paint(); }); }
  stop() { cancelAnimationFrame(this.frame); cancelAnimationFrame(this.moving); }

  private stamp(kind: Kind, state: ArtState, width: number): HTMLCanvasElement {
    const w = Math.max(6, Math.ceil(width / 8) * 8), key = `${kind} ${state} ${w}`;
    const had = this.stamps.get(key);
    if (had) return had;
    const c = document.createElement('canvas'), f = (w * this.dpr) / BOX.w, g = c.getContext('2d')!;
    c.width = Math.ceil(BOX.w * f); c.height = Math.ceil(BOX.h * f);
    g.scale(f, f); g.translate(BOX.w / 2, BOX.h / 2);
    g.lineCap = g.lineJoin = 'round';
    if (faded(state)) g.globalAlpha = 0.6;
    for (const p of partsOf(kind, state, width)) {
      if (p.t === 'rect') {
        g.beginPath(); g.roundRect(p.x, p.y, p.w, p.h, p.r);
        if (p.fill) { g.fillStyle = this.ink[p.fill]; g.fill(); }
        if (p.stroke) { g.setLineDash(p.dash ?? []); g.strokeStyle = this.ink[p.stroke]; g.lineWidth = p.sw ?? 1; g.stroke(); g.setLineDash([]); }
      } else if (p.t === 'dot') {
        g.beginPath(); g.arc(p.x, p.y, p.r, 0, Math.PI * 2); g.fillStyle = this.ink[p.fill]; g.fill();
      } else if (p.t === 'text') {
        g.font = `600 ${p.size}px ${this.font}`; g.textAlign = 'center'; g.fillStyle = this.ink[p.fill]; g.fillText(p.text, p.x, p.y);
      } else {
        const path = new Path2D(p.d);
        if (p.fill) { g.fillStyle = this.ink[p.fill]; g.fill(path); }
        g.strokeStyle = this.ink[p.stroke]; g.lineWidth = p.sw; g.stroke(path);
      }
    }
    this.stamps.set(key, c);
    return c;
  }

  private cut(text: string, width: number): string {
    const g = this.g!;
    if (g.measureText(text).width <= width) return text;
    let n = text.length;
    while (n > 1 && g.measureText(`${text.slice(0, n)}…`).width > width) n--;
    return `${text.slice(0, n)}…`;
  }

  paint() {
    const g = this.g, { w: W, h: H } = this.size, { z, x: vx, y: vy } = this.view;
    if (!g || !W) return;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const cw = CELL.w * z, ch = CELL.h * z;
    const art = z > 0.62 ? 92 * z : Math.min(cw * 0.8, 96 * z), tall = (art * BOX.h) / BOX.w;
    const named = cw >= 84, worded = cw >= 112;
    g.textBaseline = 'alphabetic';
    for (const a of this.layout.groups) {
      const x = a.x * z + vx + 4, y = (a.y + a.head) * z + vy - 10;
      if (y < -20 || y > H + 20) continue;
      g.textAlign = 'left'; g.font = `600 13px ${this.font}`; g.fillStyle = this.ink.ink;
      const title = kindWord(a.kind);
      g.fillText(title, x, y);
      const wide = g.measureText(title).width;
      g.font = `400 13px ${this.font}`; g.fillStyle = this.ink['ink-faint'];
      g.fillText(a.count.toLocaleString(), x + wide + 8, y);
    }
    let drawn = 0;
    for (const s of this.layout.spots) {
      const m = this.computers.get(s.id), x = s.x * z + vx, y = s.y * z + vy;
      if (!m || x < -cw || x > W + cw || y < -ch || y > H + ch) continue;
      drawn++;
      const cy = named ? y - 24 * z : y;
      if (s.id === this.chosen || s.id === this.hover) {
        g.beginPath(); g.roundRect(x - cw / 2 + 4 * z, y - ch / 2 + 3 * z, cw - 8 * z, ch - 6 * z, 16 * Math.min(1, z));
        g.globalAlpha = 0.08; g.fillStyle = this.ink.ink; g.fill(); g.globalAlpha = 1;
        if (s.id === this.chosen) { g.strokeStyle = this.ink.accent; g.lineWidth = 1.5; g.stroke(); }
      }
      if (m.dim) g.globalAlpha = 0.18;
      g.drawImage(this.stamp(m.kind, m.state, art), x - art / 2, cy - tall / 2, art, tall);
      if (m.person && art > 16) {
        const r = Math.max(3.5, art * 0.1), px = x + art * 0.36, py = cy - tall * 0.36;
        g.fillStyle = this.ink['ink-soft'];
        g.beginPath(); g.arc(px, py - r * 0.5, r * 0.55, 0, Math.PI * 2); g.fill();
        g.beginPath(); g.arc(px, py + r * 1.05, r, Math.PI, 0); g.fill();
      }
      if (m.waiting && art > 26) {
        g.font = `600 11px ${this.font}`;
        const text = worded ? tx('{n} waiting', { n: m.waiting }) : `+${m.waiting}`, tw = g.measureText(text).width + 12;
        const bx = Math.min(x + art * 0.3, x + cw / 2 - tw), by = cy - tall / 2 - 5;
        g.fillStyle = this.ink.paper; g.beginPath(); g.roundRect(bx, by, tw, 17, 8.5); g.fill();
        g.fillStyle = this.ink['ink-soft']; g.textAlign = 'left'; g.fillText(text, bx + 6, by + 12);
      }
      if (named) {
        g.textAlign = 'center'; g.font = `600 13px ${this.font}`; g.fillStyle = this.ink.ink;
        g.fillText(this.cut(m.name, cw - 14), x, cy + tall / 2 + 18);
        if (worded) {
          g.font = `400 12px ${this.font}`;
          g.fillStyle = m.state === 'working' ? this.ink.accent : m.state === 'busy' ? this.ink['warning-text'] : this.ink['ink-soft'];
          g.fillText(this.cut(m.word, cw - 14), x, cy + tall / 2 + 34);
        }
      }
      g.globalAlpha = 1;
    }
    this.canvas.dataset.drawn = String(drawn);
  }
}

type CanvasLook = NonNullable<Customizations['fleetCanvas']>;
const defaultLook: CanvasLook = { background: 'dots', spacing: 24 };

function useCanvasLook() {
  const [look, setLook] = useState(defaultLook);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    let current = true;
    const off = window.nekko?.onCustomizationsChanged?.((doc) => {
      current = false;
      setLook(doc.fleetCanvas ?? defaultLook);
    });
    window.nekko?.getCustomizations?.().then((doc) => {
      if (current) setLook(doc.fleetCanvas ?? defaultLook);
    }, () => { if (current) setError(true); });
    return () => { current = false; off?.(); };
  }, []);
  const save = async (next: CanvasLook) => {
    setBusy(true);
    try {
      const doc = await window.nekko.updateCustomizations({ fleetCanvas: next });
      if (!doc.fleetCanvas) throw new Error('Missing canvas preference');
      setLook(doc.fleetCanvas);
      setError(false);
    } catch { setError(true); } finally { setBusy(false); }
  };
  return { look, busy, error, save };
}

export function FleetMap({ computers, chosen, onChoose }: { computers: readonly MapComputer[]; chosen: string | null; onChoose: (id: string | null) => void }) {
  useTexts();
  const { look, busy, error, save } = useCanvasLook();
  const [open, setOpen] = useState(false);
  const customize = useRef<HTMLButtonElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const board = useRef<Board | null>(null);
  const latest = useRef(computers);
  latest.current = computers;
  // Only who is here and what they are moves anything; status only repaints.
  const places = useMemo(() => JSON.stringify(computers.map((c) => [c.id, c.name, c.kind])), [computers]);

  useLayoutEffect(() => {
    const el = canvas.current!, b = new Board(el);
    board.current = b;
    const resize = () => {
      const { width, height } = el.getBoundingClientRect();
      if (!width || !height || (width === b.size.w && height === b.size.h)) return;
      b.resize(width, height); b.place(latest.current, true); b.paint();
    };
    resize();
    b.theme();
    const sizes = new ResizeObserver(resize);
    sizes.observe(el);
    const looks = new MutationObserver(() => b.theme());
    looks.observe(document.documentElement, { attributes: true });
    // React's wheel listener is passive, and the page behind must not scroll.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const box = el.getBoundingClientRect();
      b.look(e.ctrlKey || e.metaKey ? zoomBy(b.view, Math.exp(-e.deltaY * 0.0022), { x: e.clientX - box.left, y: e.clientY - box.top }, b.layout, b.size) : { ...b.view, x: b.view.x - e.deltaX, y: b.view.y - e.deltaY });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => { b.stop(); sizes.disconnect(); looks.disconnect(); el.removeEventListener('wheel', wheel); };
  }, []);
  useLayoutEffect(() => { const b = board.current!; b.place(latest.current, true); b.draw(); }, [places]);
  useLayoutEffect(() => { const b = board.current!; b.computers = new Map(computers.map((c) => [c.id, c])); b.draw(); });
  useEffect(() => { const b = board.current!; b.chosen = chosen; if (chosen) b.show(chosen); else b.draw(); }, [chosen]);

  const drag = useRef<{ x: number; y: number; view: View; moved: boolean } | null>(null);
  const point = (e: React.PointerEvent) => { const r = canvas.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const zoom = (f: number) => { const b = board.current!; b.look(zoomBy(b.view, f, { x: b.size.w / 2, y: b.size.h / 2 }, b.layout, b.size)); };
  const fit = () => { const b = board.current!; b.look(fitAll(b.layout, b.size)); };
  const hover = (id: string | null) => { const b = board.current!; if (b.hover !== id) { b.hover = id; canvas.current!.style.cursor = id ? 'pointer' : ''; b.draw(); } };
  const key = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const arrow = ({ ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] } as Record<string, [number, number]>)[e.key];
    if (arrow) { const to = neighbour(board.current!.layout, chosen, ...arrow); if (to) onChoose(to.id); }
    else if (e.key === 'Escape' && chosen) onChoose(null);
    else if (e.key === '+' || e.key === '=') zoom(1.25);
    else if (e.key === '-') zoom(0.8);
    else if (e.key === '0') fit();
    else return;
    e.preventDefault(); e.stopPropagation();
  };
  const now = computers.find((c) => c.id === chosen);
  return (
    <div className="fleet-map" data-fleet-map data-background={look.background} style={{ backgroundSize: `${look.spacing}px ${look.spacing}px` }}>
      <canvas ref={canvas} tabIndex={0} role="application" aria-label={tx('Map of your computers. Arrow keys move from one to the next.')} onKeyDown={key}
        onPointerDown={(e) => { if (e.button) return; drag.current = { x: e.clientX, y: e.clientY, view: board.current!.view, moved: false }; canvas.current!.setPointerCapture?.(e.pointerId); }}
        onPointerMove={(e) => {
          const d = drag.current, b = board.current!;
          if (!d) { const p = point(e); hover(spotAt(b.layout, b.view, p.x, p.y)?.id ?? null); return; }
          const dx = e.clientX - d.x, dy = e.clientY - d.y;
          if (!d.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
          d.moved = true; canvas.current!.style.cursor = 'grabbing';
          b.look({ z: d.view.z, x: d.view.x + dx, y: d.view.y + dy });
        }}
        onPointerUp={(e) => { const d = drag.current, b = board.current!; drag.current = null; canvas.current!.style.cursor = ''; if (d && !d.moved) { const p = point(e); onChoose(spotAt(b.layout, b.view, p.x, p.y)?.id ?? null); } }}
        onPointerCancel={() => { drag.current = null; }} onPointerLeave={() => hover(null)} />
      <div className="fleet-map-options" onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }} onKeyDown={(e) => {
        if (open && e.key === 'Escape') { e.stopPropagation(); setOpen(false); customize.current?.focus(); }
      }}>
        <button type="button" ref={customize} aria-expanded={open} onClick={() => setOpen(!open)}>{tx('Customize')}</button>
        {open && <div className="fleet-map-settings">
          <label>{tx('Background')}
            <select value={look.background} onChange={(e) => !busy && save({ ...look, background: e.target.value as CanvasLook['background'] })}>
              <option value="dots">{tx('Dots')}</option>
              <option value="grid">{tx('Grid')}</option>
              <option value="plain">{tx('Plain')}</option>
            </select>
          </label>
          {look.background !== 'plain' && <label>{tx('Spacing')}
            <select value={look.spacing} onChange={(e) => !busy && save({ ...look, spacing: Number(e.target.value) as CanvasLook['spacing'] })}>
              {[16, 24, 32].map((n) => <option key={n} value={n}>{n} px</option>)}
            </select>
          </label>}
          <button type="button" onClick={() => !busy && save(defaultLook)}>{tx('Reset to defaults')}</button>
          {error && <span role="alert">{tx('Canvas settings unavailable.')}</span>}
        </div>}
      </div>
      <div className="fleet-map-zoom">
        <button type="button" aria-label={tx('Zoom out')} onClick={() => zoom(0.74)}>−</button>
        <button type="button" data-fleet-map-fit onClick={fit}>{tx('Fit')}</button>
        <button type="button" aria-label={tx('Zoom in')} onClick={() => zoom(1.35)}>+</button>
      </div>
      <p className="sr-only" role="status">{now ? `${now.name}. ${now.word}` : ''}</p>
    </div>
  );
}
