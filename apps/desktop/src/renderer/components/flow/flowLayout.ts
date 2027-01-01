import type { FlowComputer, FlowItem, FlowPage, FlowPerson } from './flowModel.js';

/*
 * Where everything sits on the flow map, with no window needed. People and
 * their computers stand in two wings; every app is drawn once, between them, so
 * one app used by several people is one place their lines meet.
 */

export const ART_W = 104, SPINE_W = 112;
/** Between the rows and the apps: as wide as the window allows, so the words keep their size. */
export const GAP = { min: 120, max: 230 };
export const ROW_W = { fleet: 250, automations: 290 };
const ROW_H = { fleet: 34, automations: 72 };
const LINE_H = 19, STOP_H = 60, HEAD_H = 44, FOLD_H = 96;
/** Steps from left to right: the name, then one cell for each step, up to `max` of them. */
/** What starts it next, unless its first step already says the same beside it. */
export const laneNext = (i: FlowItem) => (i.next === i.stops[0]?.name ? undefined : i.next);
export const LANE = { name: 240, stop: 122, max: 6 };
/** On Automations each computer and what runs on it stand on one panel: its padding, and the room above and below each automation. */
export const PANEL = { pad: 20, row: 14, gap: 20, art: 32 };
/** One step of an open automation that runs left to right. */
const ACROSS_W = 184;
/** Taller than this, people are drawn folded, one line each. */
export const FOLD_AT = 2100;
/** This few matches unfold in place, among folded people. */
const UNFOLD = 14;
/** From a line's start to its text. */
export const INDENT = 26;

export type Measure = (text: string, font: 'row' | 'title' | 'small') => number;
/** How many lines `text` takes in `width`: words wrap whole, and a word longer than the line breaks. */
export function linesOf(text: string, width: number, font: 'row' | 'title' | 'small', measure: Measure): number {
  let lines = 1, used = 0;
  const space = measure(' ', font);
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const w = measure(word, font);
    if (used && used + space + w <= width) { used += space + w; continue; }
    if (used) lines++;
    lines += Math.max(0, Math.ceil(w / width) - 1);
    used = w > width ? w % width : w;
  }
  return lines;
}

export interface Row { item: FlowItem; side: 0 | 1; x: number; y: number; h: number; w: number; head: number; lit: boolean; folded?: string; open: boolean; across?: boolean; stops: { x: number; y: number; w: number; h: number }[] }
/** One computer's part of the Automations map; `rules` are the lines between its automations. */
export interface Panel { id: string; x: number; y: number; w: number; h: number; rowX: number; rowW: number; rules: number[] }
export interface Fold { person: string; side: 0 | 1; x: number; y: number; computers: string[]; items: FlowItem[] }
export interface AppHub { id: string; x: number; y: number; users: FlowItem[] }
export interface Wire {
  key: string; d: string; kind: 'own' | 'use' | 'rail'; look: 'rest' | 'lit' | 'dim' | 'new' | 'stop'; width?: number; run?: boolean;
  /** What it joins, for hover. */
  ends: string[];
}
export interface FlowLayout {
  people: { id: string; x: number; y: number }[];
  computers: { id: string; side: 0 | 1; x: number; y: number }[];
  panels: Panel[]; rows: Row[]; folds: Fold[]; apps: AppHub[]; wires: Wire[];
  width: number; height: number; spineX: number;
  /** Top of the person explicitly unfolded in the Top to bottom Automations map. */
  unfolded?: { x: number; y: number; w: number };
  /** Each automation is a line of named steps from left to right. */
  lanes?: boolean;
}

export interface LayoutInput {
  page: FlowPage;
  people: readonly FlowPerson[]; computers: readonly FlowComputer[]; items: readonly FlowItem[];
  open: string | null;
  lit: (i: FlowItem) => boolean;
  /** Something is tagged or open, so the rest stands back. */
  scoped: boolean;
  /** Only this app's lines are lit when it is tagged. */
  app?: string;
  /** An explicitly tagged person unfolds even when there are many matches. */
  person?: string;
  /** The width a row's status takes beside its name. */
  status: (i: FlowItem) => string;
  /** The window's width, for how far apart the two sides stand. */
  width?: number;
  /** Steps run from left to right, not from top to bottom. */
  across?: boolean;
  measure: Measure;
}

const curve = (x1: number, y1: number, x2: number, y2: number) => { const d = (x2 - x1) * 0.55, r = (n: number) => Math.round(n * 10) / 10; return `M${r(x1)} ${r(y1)}C${r(x1 + d)} ${r(y1)} ${r(x2 - d)} ${r(y2)} ${r(x2)} ${r(y2)}`; };
const sum = <T,>(list: readonly T[], f: (x: T) => number) => list.reduce((t, x) => t + f(x), 0);

/** One automation by itself, its steps from left to right, starting at its computer. */
function openAcross(item: FlowItem, measure: Measure): FlowLayout {
  const x = ART_W + 16, text = ACROSS_W - 24, railY = HEAD_H + 18 + 13;
  const w = Math.max(ACROSS_W * item.stops.length, INDENT + measure(item.title, 'title') + 20);
  const stops = item.stops.map((s, n) => ({ x: x + n * ACROSS_W, y: HEAD_H + 18, w: text, h: 34 + linesOf(s.name, text, 'row', measure) * LINE_H + 18 * (1 + (s.note ? 1 : 0)) + (s.was ? linesOf(s.was, text, 'small', measure) * 16 : 0) }));
  const h = Math.max(110, ...stops.map((s) => s.y + s.h)), self = `i:${item.key}`;
  const broke = item.stops.findIndex((s) => s.did === 'failed');
  const wires = item.stops.map((s, n): Wire => ({
    key: `step:${item.key}:${s.key}`, kind: 'rail', ends: [self], run: item.state === 'running',
    look: s.change === 'removed' ? 'rest' : s.change ? 'new' : broke >= 0 && n > broke ? 'rest' : 'lit',
    d: `M${n ? stops[n - 1].x + 30 : ART_W / 2 + 36} ${railY}H${stops[n].x - 4}`,
  }));
  return {
    people: [], panels: [], folds: [], apps: [], wires, spineX: x + w, width: x + w, height: h,
    computers: [{ id: item.computer, side: 0, x: 0, y: railY - 24 }],
    rows: [{ item, side: 0, x, y: 0, h, w, head: HEAD_H + 18, lit: true, open: true, across: true, stops }],
  };
}

export function layoutFlow(input: LayoutInput): FlowLayout {
  const { page, items, open, lit, scoped, measure } = input, opened = input.across && items.find((i) => i.key === open);
  if (opened) return openAcross(opened, measure);
  const fleet = page === 'fleet', lanes = !!input.across && !fleet, base = ROW_H[page], inset = fleet ? 0 : PANEL.pad, lead = fleet ? 0 : PANEL.row - 7;
  // A computer and its rows: wide enough on a panel that the lines pass beside its name.
  const beside = ART_W + (fleet ? 16 : PANEL.art);
  const cells = (i: FlowItem) => Math.min(LANE.max, i.stops.length);
  const nameSpan = lanes ? LANE.name : ROW_W[page], w = lanes ? LANE.name + Math.max(1, ...items.map(cells)) * LANE.stop : nameSpan;
  const statusW = (i: FlowItem) => { const s = input.status(i); return s ? measure(s, 'small') + 22 : 0; };
  const nameW = (i: FlowItem) => nameSpan - INDENT - (fleet ? statusW(i) : 0);
  const nameLines = new Map(items.map((i) => [i.key, linesOf(i.title, Math.max(90, nameW(i)), 'row', measure)]));
  // Under the name on Automations: how it went and what is next, on as many lines as they need.
  const metaLines = new Map(fleet ? [] : items.map((i) => [i.key, linesOf(`${i.note} ${(lanes ? laneNext(i) : i.next) ?? ''}`, nameSpan - INDENT - (lanes ? 26 : 24), 'small', measure)] as const));
  const closedH = (i: FlowItem) => { const more = ((nameLines.get(i.key) ?? 1) - 1) * LINE_H + ((metaLines.get(i.key) ?? 1) - 1) * 18; if (!lanes) return base + more + lead; const steps = i.stops.some((s) => linesOf(s.name, LANE.stop - 12, 'small', measure) > 1) ? 52 : 37; return PANEL.row * 2 + Math.max(40 + more, steps); };
  const headOf = (i: FlowItem) => lead + HEAD_H + (linesOf(i.title, w - INDENT, 'title', measure) - 1) * 21 + 18;
  const stopH = (i: FlowItem, n: number) => {
    const s = i.stops[n], text = w - INDENT - 12;
    return STOP_H + (linesOf(s.name, text, 'row', measure) - 1) * LINE_H + (s.note ? (linesOf(s.note, text - 60, 'small', measure) - 1) * 16 : 0) + (s.was ? linesOf(s.was, text, 'small', measure) * 16 : 0);
  };
  const openH = (i: FlowItem) => headOf(i) + sum(i.stops.map((_, n) => n), (n) => stopH(i, n)) + 10;
  const hOf = (i: FlowItem) => (i.key === open ? openH(i) : closedH(i));

  type Group = { id: string; computers: { id: string; items: FlowItem[] }[]; folded: boolean };
  const byComputer = new Map<string, FlowItem[]>();
  for (const i of items) { const l = byComputer.get(i.computer); if (l) l.push(i); else byComputer.set(i.computer, [i]); }
  let groups: Group[] = input.people.map((p) => ({
    id: p.id, folded: false,
    computers: input.computers.filter((c) => c.person === p.id).map((c) => ({ id: c.id, items: byComputer.get(c.id) ?? [] })).filter((c) => fleet || c.items.length),
  })).filter((g) => g.computers.length);
  // The computer's own picture, name and note, which a panel is never shorter than.
  const named = new Map(input.computers.map((c) => [c.id, 84 + linesOf(c.name, ART_W, 'row', measure) * 17 + (c.note ? linesOf(c.note, ART_W, 'small', measure) * 16 : 0)]));
  const blockH = (c: { id: string; items: FlowItem[] }, f: (i: FlowItem) => number) => Math.max(fleet ? 94 : named.get(c.id) ?? 94, sum(c.items, f));
  const compH = (c: { id: string; items: FlowItem[] }, f: (i: FlowItem) => number) => blockH(c, f) + (fleet ? 26 : PANEL.gap);
  const groupH = (g: Group, f: (i: FlowItem) => number) => (g.folded ? FOLD_H : 40 + sum(g.computers, (c) => compH(c, f)) + 24);

  const folding = sum(groups, (g) => groupH(g, closedH)) > FOLD_AT;
  if (folding) {
    const found = scoped ? items.filter(lit) : [], few = found.length > 0 && found.length <= UNFOLD;
    const matchedPeople = new Set(found.map((i) => i.person));
    groups = groups.map((g) => {
      if (!(few || g.id === input.person) || !matchedPeople.has(g.id)) return { ...g, folded: true };
      return { ...g, computers: g.computers.map((c) => ({ ...c, items: c.items.filter(lit) })).filter((c) => c.items.length) };
    });
  }

  // Two wings as even as they can be, people kept in order.
  const tall = groups.map((g) => groupH(g, closedH));
  let cut = groups.length;
  const worst = (n: number) => Math.max(sum(tall.slice(0, n), (x) => x), sum(tall.slice(n), (x) => x));
  // Steps from left to right read one way, so everyone stands on one side.
  if (!lanes) for (let n = 1; n < groups.length; n++) if (worst(n) < worst(cut)) cut = n;
  const wings = [groups.slice(0, cut), groups.slice(cut)];
  // With no app there is no column between the Automations wings (or beyond a single wing).
  const spineW = fleet || groups.some((g) => g.computers.some((c) => c.items.some((i) => i.apps.length))) ? SPINE_W : 0;
  const room = input.width ? (input.width - 64 - spineW) / (lanes ? 1 : 2) - beside - w - inset * 2 : GAP.max;
  const gap = Math.max(GAP.min, Math.min(GAP.max, room));
  const wing = beside + w + inset * 2, spineX = wing + gap;
  const rightX = spineX + spineW + gap;
  const end = wings[1].length ? rightX + wing : spineW ? spineX + spineW : wing;
  const closed = wings.map((l) => sum(l, (g) => groupH(g, closedH))), top = Math.max(...closed, 0);

  const out: FlowLayout = { people: [], computers: [], panels: [], rows: [], folds: [], apps: [], wires: [], spineX, lanes, width: end, height: 0 };
  let bottom = top;
  wings.forEach((list, s) => {
    const side = s as 0 | 1, from = side ? rightX : 0, cX = from + inset + (side ? w + beside - ART_W : 0), rX = from + inset + (side ? 0 : beside);
    let y = (top - closed[side]) / 2;
    for (const g of list) {
      if (g.folded) {
        const all = g.computers.flatMap((c) => c.items), x = side ? rX : 30;
        out.folds.push({ person: g.id, side, x, y, computers: g.computers.map((c) => c.id), items: all });
        for (const item of all) out.rows.push({ item, side, x, y, h: 0, w, head: 0, lit: lit(item), folded: g.id, open: false, stops: [] });
        y += FOLD_H;
        continue;
      }
      if (folding && !fleet && !lanes && g.id === input.person) out.unfolded = { x: from, y, w: wing };
      out.people.push({ id: g.id, x: from, y });
      y += 40;
      for (const c of g.computers) {
        out.computers.push({ id: c.id, side, x: cX, y: fleet ? y : y + 16 });
        const block = blockH(c, hOf), panel: Panel = { id: c.id, x: from, y, w: wing, h: block, rowX: rX - from, rowW: w, rules: [] };
        if (!fleet) out.panels.push(panel);
        // One or two automations beside a tall name stand at its middle.
        let ry = y + (fleet ? (c.items.length === 1 && c.items[0].key !== open ? 17 : 0) : (block - sum(c.items, hOf)) / 2);
        for (const item of c.items) {
          const isOpen = item.key === open, head = isOpen ? headOf(item) : 0, row: Row = { item, side, x: rX, y: ry, h: hOf(item), w, head, lit: lit(item), open: isOpen, stops: [] };
          if (isOpen) {
            let sy = ry + head;
            item.stops.forEach((_, n) => {
              const h = stopH(item, n);
              row.stops.push({ x: rX - 5, y: sy, w, h });
              sy += h;
            });
          }
          if (row.y > panel.y && item !== c.items[0]) panel.rules.push(row.y - panel.y);
          out.rows.push(row);
          ry += row.h;
        }
        y += compH(c, hOf);
      }
      y += 24;
    }
    bottom = Math.max(bottom, y);
  });
  out.height = bottom;

  // Every app once, beside the middle of what uses it.
  const users = new Map<string, Row[]>();
  for (const r of out.rows) for (const a of r.item.apps) { const l = users.get(a); if (l) l.push(r); else users.set(a, [r]); }
  const order = [...users].map(([id, rows]) => ({ id, rows, mean: sum(rows, (r) => r.y) / rows.length })).sort((a, b) => a.mean - b.mean || a.id.localeCompare(b.id));
  const step = Math.max(104, Math.min(150, (top - 20) / Math.max(1, order.length)));
  const first = order.length === 1 ? Math.max(0, Math.min(top - step, order[0].mean - 20)) : (top - step * order.length) / 2 + 10;
  out.apps = order.map(({ id, rows }, i) => ({ id, x: spineX, y: first + i * step, users: rows.map((r) => r.item) }));
  if (order.length) out.height = Math.max(out.height, first + order.length * step);
  const hub = new Map(out.apps.map((a) => [a.id, { x: a.x + SPINE_W / 2, y: a.y + 20 }]));

  const place = new Map(out.computers.map((c) => [c.id, c]));
  const nameEnd = (r: Row) => lanes && !r.folded ? LANE.name + cells(r.item) * LANE.stop - 6 : INDENT + (r.open ? Math.min(w - INDENT, measure(r.item.title, 'title')) : Math.min(nameW(r.item), measure(r.item.title, 'row')) + (fleet ? statusW(r.item) : 0));
  const bundles = new Map<string, { rows: Row[]; app: string }>();
  for (const r of out.rows) {
    const { item } = r, look = !scoped ? 'rest' : r.lit ? 'lit' : 'dim', self = `i:${item.key}`, who = `p:${item.person}`, comp = `c:${item.computer}`;
    if (r.folded) {
      for (const a of item.apps) { const k = `${r.folded}>${a}`, b = bundles.get(k); if (b) b.rows.push(r); else bundles.set(k, { rows: [r], app: a }); }
      continue;
    }
    const c = place.get(item.computer), mid = r.y + (fleet ? 17 : PANEL.row + (r.open ? 10 : 9));
    if (c) {
      const reach = fleet ? 36 : 42, cx = c.x + ART_W / 2 + (r.side ? -reach : reach), cy = c.y + 24;
      out.wires.push({ key: `own:${item.key}`, kind: 'own', look, d: r.side ? curve(cx, cy, r.x + nameEnd(r) + 8, mid) : curve(cx, cy, r.x - 8, mid), ends: [self, comp, who], run: item.state === 'running' && !scoped });
    }
    const toHub = (id: string, x: number, y: number) => { const h = hub.get(id)!; return curve(x, y, h.x + (r.side ? 25 : -25), h.y); };
    if (r.open) {
      if (r.stops.length) out.wires.push({ key: `rail:${item.key}`, kind: 'rail', look: 'lit', d: `M${r.x + 8} ${r.y + 32 + lead}V${r.stops.at(-1)!.y + 13}`, ends: [self] });
      item.stops.forEach((s, n) => {
        if (!s.app || s.change === 'removed') return;
        const words = Math.min(w - INDENT, Math.max(measure(s.name, 'row'), measure(`${s.note ?? ''}`, 'small') + 70));
        out.wires.push({ key: `stop:${item.key}:${s.key}`, kind: 'use', look: s.change ? 'new' : s.did === 'failed' ? 'stop' : 'lit', d: toHub(s.app, r.side ? r.x - 10 : r.x + INDENT + words + 14, r.stops[n].y + 13), ends: [self, `a:${s.app}`], run: true });
      });
    } else {
      for (const a of item.apps) {
        const on = r.lit && (!input.app || input.app === a);
        out.wires.push({ key: `use:${item.key}:${a}`, kind: 'use', look: !scoped ? 'rest' : on ? 'lit' : r.lit ? 'rest' : 'dim', d: toHub(a, r.side ? r.x - 8 : r.x + nameEnd(r) + 10, mid), ends: [self, `a:${a}`, who, comp], run: item.state === 'running' && (!scoped || on) });
      }
    }
  }
  for (const [key, { rows, app }] of bundles) {
    const r = rows[0], h = hub.get(app)!, on = rows.some((x) => x.lit), fold = out.folds.find((f) => f.person === r.folded)!, from = r.side ? r.x - 10 : fold.x + Math.max(110, Math.min(6, fold.computers.length) * 37) + 14;
    out.wires.push({ key: `many:${key}`, kind: 'use', look: !scoped ? 'rest' : on && (!input.app || input.app === app) ? 'lit' : 'dim', width: 1 + Math.log2(rows.length) * 0.8, d: curve(from, r.y + 34, h.x + (r.side ? 24 : -24), h.y), ends: [`p:${r.item.person}`, `a:${app}`], run: !scoped && rows.some((x) => x.item.state === 'running') });
  }
  return out;
}

export interface Camera { z: number; x: number; y: number }
export const CAMERA = { min: 0.2, max: 1.8, far: 0.52 };

/** The view that shows all of it, or the open automation; `step` is the stop that must be in it. */
export function cameraFor(l: FlowLayout, size: { width: number; height: number }, step: string | null = null): Camera {
  let [x0, y0, x1, y1] = [0, 0, l.width, l.height];
  const open = l.rows.find((r) => r.open), one = l.width < l.spineX * 1.5, stop = open?.stops[open.item.stops.findIndex((s) => s.key === step)];
  // The message box floats over the whole map, and stands under an open automation.
  const pad = { top: 16, bottom: open ? 16 : 100, side: 32 };
  if (open && !open.across) [x0, y0, x1, y1] = open.side ? [l.spineX - 30, open.y - 40, l.width, open.y + open.h + 20] : [0, open.y - 40, l.spineX + SPINE_W + 30, open.y + open.h + 20];
  const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0), room = { w: Math.max(80, size.width - pad.side * 2), h: Math.max(80, size.height - pad.top - pad.bottom) };
  const z = Math.max(CAMERA.min, Math.min(room.w / w, room.h / h, open || one ? 1.12 : 1.05));
  const mid = { x: size.width / 2 - ((x0 + x1) / 2) * z, y: pad.top + room.h / 2 - ((y0 + y1) / 2) * z };
  // More steps than fit are read from the first one, at a size their words can be read.
  if (open?.across) {
    const near = Math.max(z, Math.min(0.85, room.h / h));
    if (near <= z) return { z, ...mid };
    const left = pad.side - x0 * near, right = size.width - pad.side - x1 * near;
    return { z: near, x: stop ? Math.max(right, Math.min(left, size.width / 2 - (stop.x + stop.w / 2) * near)) : left, y: pad.top + room.h / 2 - ((y0 + y1) / 2) * near };
  }
  // Fit the selected wing, not the full height of its rows or the other wing.
  if (!open && l.unfolded) {
    const { x, y, w } = l.unfolded;
    const near = Math.max(z, CAMERA.far, Math.min(0.8, room.w / w));
    return { z: near, x: size.width / 2 - (x + w / 2) * near, y: pad.top - y * near };
  }
  // A line taller than the window is read from its top; so is a map of many lines.
  if (open || l.lanes) {
    const near = Math.max(z, Math.min(open ? 0.85 : 0.8, room.w / w));
    if (near > z) return { z: near, x: size.width / 2 - ((x0 + x1) / 2) * near, y: Math.min(pad.top - y0 * near, stop ? size.height - pad.bottom - (stop.y + stop.h) * near : Infinity) };
  }
  return { z, ...mid };
}
export function zoomBy(v: Camera, factor: number, at: { x: number; y: number }): Camera {
  const z = Math.min(CAMERA.max, Math.max(CAMERA.min, v.z * factor)), k = z / v.z;
  return { z, x: at.x - (at.x - v.x) * k, y: at.y - (at.y - v.y) * k };
}
