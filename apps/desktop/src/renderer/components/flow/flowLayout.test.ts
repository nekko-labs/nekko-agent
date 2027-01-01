import { describe, expect, it } from 'vitest';
import { CAMERA, cameraFor, FOLD_AT, GAP, LANE, layoutFlow, PANEL, linesOf, zoomBy, type LayoutInput } from './flowLayout.js';
import type { FlowComputer, FlowItem, FlowPerson } from './flowModel.js';

const measure = (t: string) => t.length * 7;
const person = (id: string): FlowPerson => ({ id, name: id });
const computer = (id: string, p: string): FlowComputer => ({ id, name: id, person: p, kind: 'pc', art: 'free' });
const item = (key: string, c: string, p: string, apps: string[] = [], over: Partial<FlowItem> = {}): FlowItem => ({ key, id: key, kind: 'scheduled', title: key, computer: c, person: p, state: 'ready', note: '', stops: [], apps: apps as FlowItem['apps'], ...over });
const stops = [{ key: 'a', role: 'start' as const, name: 'Every day' }, { key: 'b', role: 'app' as const, name: 'Send it', app: 'gmail' as const }, { key: 'c', role: 'ask' as const, name: 'Ask' }];
const base = (over: Partial<LayoutInput> = {}): LayoutInput => ({
  page: 'fleet', people: [person('a'), person('b')], computers: [computer('a1', 'a'), computer('b1', 'b')],
  items: [item('one', 'a1', 'a', ['gmail']), item('two', 'b1', 'b', ['gmail', 'slack'], { stops })],
  open: null, lit: () => true, scoped: false, status: () => '', measure, ...over,
});
const company = (n: number) => {
  const people = Array.from({ length: n }, (_, i) => person(`p${i}`)), computers = people.flatMap((p) => [0, 1, 2, 3].map((j) => computer(`${p.id}-${j}`, p.id)));
  return { people, computers, items: computers.map((c, i) => item(`i${i}`, c.id, c.person, i % 2 ? ['gmail'] : ['slack'])) };
};

describe('the flow map', () => {
  it('draws an app once, with a line from everyone who uses it', () => {
    const l = layoutFlow(base());
    expect(l.apps.map((a) => [a.id, a.users.length]).sort()).toEqual([['gmail', 2], ['slack', 1]]);
    expect(l.wires.filter((w) => w.kind === 'use' && w.ends.includes('a:gmail')).map((w) => w.ends[0])).toEqual(['i:one', 'i:two']);
  });
  it('puts people on two sides of the apps, and one person on one', () => {
    const l = layoutFlow(base());
    expect(l.computers.map((c) => c.side)).toEqual([0, 1]);
    const one = layoutFlow(base({ people: [person('a')] }));
    expect(one.width).toBeLessThan(l.width);
    expect(one.rows.map((r) => r.item.key)).toEqual(['one']);
  });
  it('never lays two rows of one side over each other', () => {
    const c = company(3);
    for (const page of ['fleet', 'automations'] as const) for (const open of [null, 'i1']) {
      const rows = layoutFlow(base({ ...c, page, open })).rows;
      for (const side of [0, 1]) {
        const s = rows.filter((r) => r.side === side).sort((x, y) => x.y - y.y);
        for (let i = 1; i < s.length; i++) expect(s[i].y).toBeGreaterThanOrEqual(s[i - 1].y + s[i - 1].h);
      }
    }
  });
  it('gives a long name the lines it needs instead of cutting it', () => {
    const long = 'Collect every invoice from the shared mailbox and file it by month and supplier';
    const rows = layoutFlow(base({ people: [person('a')], items: [item(long, 'a1', 'a'), item('next', 'a1', 'a')] })).rows;
    expect(rows[0].h).toBeGreaterThan(34);
    expect(rows[1].y).toBeGreaterThanOrEqual(rows[0].y + rows[0].h);
    expect(linesOf('aaaa bbbb', 30, 'row', measure)).toBe(2);
    expect(linesOf('aaaaaaaaaa', 30, 'row', measure)).toBe(3);
  });
  it('top to bottom, opens one in place with its steps under each other', () => {
    const l = layoutFlow(base({ open: 'two', lit: (i) => i.key === 'two', scoped: true })), row = l.rows.find((r) => r.open)!;
    expect(new Set(row.stops.map((s) => s.x)).size).toBe(1);
    expect(row.stops[1].y).toBeGreaterThanOrEqual(row.stops[0].y + row.stops[0].h);
    expect(l.wires.filter((w) => w.key.startsWith('stop:')).map((w) => w.look)).toEqual(['lit']);
    expect(l.rows).toHaveLength(2);
  });
  it('left to right, opens one by itself with its steps beside each other', () => {
    const broke = stops.map((s, n) => (n === 1 ? { ...s, did: 'failed' as const } : s));
    const l = layoutFlow(base({ across: true, open: 'two', scoped: true, items: [item('one', 'a1', 'a'), item('two', 'b1', 'b', ['gmail'], { stops: broke })] })), row = l.rows[0];
    expect(l.rows.map((r) => r.item.key)).toEqual(['two']);
    expect(l.computers.map((c) => c.id)).toEqual(['b1']);
    expect(new Set(row.stops.map((s) => s.y)).size).toBe(1);
    for (let n = 1; n < 3; n++) expect(row.stops[n].x).toBeGreaterThanOrEqual(row.stops[n - 1].x + row.stops[n - 1].w);
    // The line is quiet after the step it stopped at.
    expect(l.wires.map((w) => w.look)).toEqual(['lit', 'lit', 'rest']);
  });
  it('left to right, every automation is a line that ends at its apps, everyone on one side', () => {
    const l = layoutFlow(base({ page: 'automations', across: true })), row = l.rows.find((r) => r.item.key === 'two')!;
    expect(l.lanes).toBe(true);
    expect(l.computers.map((c) => c.side)).toEqual([0, 0]);
    expect(row.w).toBe(LANE.name + 3 * LANE.stop);
    expect(row.x + row.w).toBeLessThan(l.spineX);
    expect(layoutFlow(base({ across: true })).lanes).toBe(false);
  });
  it('Automations stands each computer and its automations on one panel, with a line between them', () => {
    const items = [item('one', 'a1', 'a', ['gmail']), item('two', 'a1', 'a', [], { stops }), item('three', 'a1', 'a'), item('four', 'b1', 'b')];
    for (const across of [true, false]) for (const open of across ? [null] : [null, 'two']) {
      const l = layoutFlow(base({ page: 'automations', across, open, items }));
      expect(l.panels.map((p) => [p.id, p.rules.length])).toEqual([['a1', 2], ['b1', 0]]);
      for (const p of l.panels) {
        const rows = l.rows.filter((r) => r.item.computer === p.id), art = l.computers.find((c) => c.id === p.id)!;
        for (const r of rows) {
          expect(r.x).toBeGreaterThanOrEqual(p.x + PANEL.pad);
          expect(r.x + r.w).toBeLessThanOrEqual(p.x + p.w - PANEL.pad);
          expect(r.y).toBeGreaterThanOrEqual(p.y);
          expect(r.y + r.h).toBeLessThanOrEqual(p.y + p.h);
        }
        expect(art.x).toBeGreaterThanOrEqual(p.x + PANEL.pad);
        expect(rows.slice(1).map((r) => r.y - p.y)).toEqual(p.rules);
      }
    }
    expect(layoutFlow(base({ items })).panels).toEqual([]);
  });
  it('keeps no room for apps when nothing uses one', () => {
    const l = layoutFlow(base({ page: 'automations', across: true, people: [person('a')], items: [item('one', 'a1', 'a')] }));
    expect(l.width).toBe(l.panels[0].w);
  });
  it('keeps both wings visible on Fit at 725px with no apps', () => {
    const size = { width: 725, height: 600 };
    const l = layoutFlow(base({ page: 'automations', width: size.width, items: [item('one', 'a1', 'a'), item('two', 'b1', 'b')] }));
    const [left, right] = l.panels;
    expect(l.computers.map((c) => c.side)).toEqual([0, 1]);
    expect(right.x - (left.x + left.w)).toBe(2 * GAP.min);
    expect(l.width).toBe(right.x + right.w);
    expect(cameraFor(l, size).z).toBeGreaterThanOrEqual(CAMERA.far);
  });
  it('lights what matches and only the tagged app\'s lines', () => {
    const l = layoutFlow(base({ scoped: true, app: 'gmail', lit: (i) => i.key === 'two' }));
    const look = (k: string) => l.wires.find((w) => w.key === k)?.look;
    expect([look('use:two:gmail'), look('use:two:slack'), look('use:one:gmail')]).toEqual(['lit', 'rest', 'dim']);
  });
  it('folds a large company to a line for each person, and unfolds the few that match', () => {
    const c = company(12), all = layoutFlow(base(c));
    expect(all.folds).toHaveLength(12);
    expect(all.height).toBeLessThan(FOLD_AT);
    expect(all.wires.filter((w) => w.key.startsWith('many:')).every((w) => (w.width ?? 0) > 1)).toBe(true);
    const some = layoutFlow(base({ ...c, scoped: true, lit: (i) => i.person === 'p3' }));
    expect(some.folds).toHaveLength(11);
    expect(some.rows.filter((r) => !r.folded).map((r) => r.item.person)).toEqual(['p3', 'p3', 'p3', 'p3']);
  });
  it('unfolds an explicitly tagged person with 30 short left-to-right automations', () => {
    const own = Array.from({ length: 30 }, (_, n) => item(`Job ${n}`, 'a1', 'a', [], { stops: [stops[0]] }));
    const input = base({ page: 'automations', across: true, items: [...own, item('Other', 'b1', 'b')] });
    expect(layoutFlow(input).folds.map((f) => f.person)).toEqual(['a', 'b']);
    const scoped = { ...input, scoped: true, lit: (i: FlowItem) => i.person === 'a' };
    expect(layoutFlow(scoped).folds.map((f) => f.person)).toEqual(['a', 'b']);
    const selected = layoutFlow({ ...scoped, person: 'a' });
    expect(selected.folds.map((f) => f.person)).toEqual(['b']);
    expect(selected.rows.filter((r) => !r.folded).map((r) => r.item)).toEqual(own);
  });
  it('stands closer together in a smaller window', () => {
    expect(layoutFlow(base({ width: 1000 })).spineX).toBeLessThan(layoutFlow(base({ width: 2000 })).spineX);
    expect(layoutFlow(base({ width: 100 })).spineX).toBe(104 + 16 + 250 + GAP.min);
  });
  it('is empty without falling over', () => {
    const l = layoutFlow(base({ people: [], computers: [], items: [] }));
    expect([l.rows.length, l.height]).toEqual([0, 0]);
    expect(Number.isFinite(cameraFor(l, { width: 800, height: 600 }).z)).toBe(true);
  });
  it('leaves out an item whose computer is not on the map', () => expect(layoutFlow(base({ items: [item('lost', 'gone', 'a', ['gmail'])] })).apps).toEqual([]));
});

describe('the camera', () => {
  it('fits everything, and reads an open one at a readable size', () => {
    const size = { width: 1000, height: 600 }, l = layoutFlow(base()), v = cameraFor(l, size);
    expect(v.x).toBeGreaterThanOrEqual(0);
    expect(v.x + l.width * v.z).toBeLessThanOrEqual(size.width + 1);
    // One longer than the window keeps the picked step in it, either way round.
    const many = Array.from({ length: 14 }, (_, n) => ({ key: `s${n}`, role: 'agent' as const, name: `Step ${n}` })), last = many[13].key;
    for (const across of [true, false]) {
      const open = layoutFlow(base({ across, open: 'two', scoped: true, items: [item('two', 'b1', 'b', [], { stops: many })] })), near = cameraFor(open, size, last), stop = open.rows.find((r) => r.open)!.stops[13];
      expect(near.z).toBeGreaterThan(0.6);
      expect(near.x + (stop.x + stop.w) * near.z).toBeLessThanOrEqual(size.width);
      expect(near.y + (stop.y + stop.h) * near.z).toBeLessThanOrEqual(size.height);
    }
  });
  it('zooms around the pointer, within limits', () => {
    const v = zoomBy({ z: 1, x: 10, y: 20 }, 1.5, { x: 100, y: 100 });
    expect([(100 - v.x) / v.z, (100 - v.y) / v.z]).toEqual([90, 80]);
    expect(zoomBy(v, 100, { x: 0, y: 0 }).z).toBe(1.8);
  });
});
