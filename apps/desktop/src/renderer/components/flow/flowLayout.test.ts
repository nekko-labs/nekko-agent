import { describe, expect, it } from 'vitest';
import { cameraFor, FOLD_AT, GAP, layoutFlow, linesOf, zoomBy, type LayoutInput } from './flowLayout.js';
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
  it('opens one in place, and makes room in it for what is said', () => {
    const shut = layoutFlow(base({ open: 'two', lit: (i) => i.key === 'two', scoped: true })), said = layoutFlow(base({ open: 'two', lit: (i) => i.key === 'two', scoped: true, note: { after: 1, height: 100 } }));
    const [a, b] = [shut, said].map((l) => l.rows.find((r) => r.open)!);
    expect(b.stops[1].y).toBe(a.stops[1].y);
    expect(b.stops[2].y).toBe(a.stops[2].y + 100);
    expect(b.h).toBe(a.h + 100);
    expect(said.wires.filter((w) => w.key.startsWith('stop:')).map((w) => w.look)).toEqual(['lit']);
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
    const open = layoutFlow(base({ open: 'two', scoped: true, note: { after: 1, height: 900 } })), near = cameraFor(open, size), row = open.rows.find((r) => r.open)!;
    expect(near.z).toBeGreaterThan(0.6);
    expect(near.y + (row.note!.y + row.note!.h) * near.z).toBeLessThanOrEqual(size.height - 90);
  });
  it('zooms around the pointer, within limits', () => {
    const v = zoomBy({ z: 1, x: 10, y: 20 }, 1.5, { x: 100, y: 100 });
    expect([(100 - v.x) / v.z, (100 - v.y) / v.z]).toEqual([90, 80]);
    expect(zoomBy(v, 100, { x: 0, y: 0 }).z).toBe(1.8);
  });
});
