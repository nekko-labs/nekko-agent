import { describe, expect, it } from 'vitest';
import type { PendingInput, SessionSummary, TerminalInfo } from '@nekko-agent/shared';
import { allPanes, extent, findPane, isSplit, removePane, type WbPane } from './layout.js';
import {
  DEFAULT_AGENT_PANEL,
  readAgentPanel,
  DEFAULT_WALL_STATE,
  DEFAULT_MONITORS_DOCK,
  DEFAULT_WALL_LAYOUT,
  MONITORS,
  WALL_KINDS,
  sanitizeWallLayout,
  sanitizeMonitorsDock,
  LEGACY_GRID_KEY,
  WALL_STATE_KEY,
  addPane,
  addZone,
  applySnap,
  clearZone,
  fillZone,
  nextZoneName,
  nextZoneTint,
  agentZoneTints,
  renameZone,
  setZoneTint,
  zoneTints,
  zoneOf,
  openWallPane,
  replaceWallChat,
  startZones,
  targetZone,
  autoShape,
  evenTree,
  filterTree,
  snapFraction,
  splitBoundary,
  treeShape,
  leafRects,
  loadWallState,
  migrateGridState,
  reconcileWall,
  ribbonItems,
  toWallSetting,
  saveWallState,
  seedWall,
  tileTree,
  wallPane,
} from './commandWall.js';

const chat = (id: string, extra: Partial<SessionSummary> = {}): SessionSummary =>
  ({ id, title: id, createdAt: 1_000, updatedAt: 1_000, ...extra }) as unknown as SessionSummary;
const term = (id: string, running = true): TerminalInfo =>
  ({ id, title: id, cwd: '/', shell: 'sh', createdAt: 1_000, running }) as TerminalInfo;
const panes = (n: number): WbPane[] => Array.from({ length: n }, (_, i) => wallPane('chat', `c${i}`));
const refs = (root: ReturnType<typeof tileTree>) => allPanes(root).map((p) => p.refId);

describe('snap to grid', () => {
  // Two windows side by side over one full-width window, sized unevenly.
  const [a, b, c] = panes(3);
  const lopsided = { id: 'split_col', dir: 'col' as const, sizes: [0.8, 0.2], children: [
    { id: 'split_row', dir: 'row' as const, sizes: [0.7, 0.3], children: [a, b] },
    c,
  ] };
  it('evens every split by how many windows each side holds, keeping the structure', () => {
    const even = evenTree(lopsided)!;
    expect(treeShape(even)).toBe(treeShape(lopsided));
    const rects = leafRects(even);
    expect(rects.get(a.id)).toEqual({ x: 0, y: 0, width: 0.5, height: 0.5 });
    expect(rects.get(b.id)).toEqual({ x: 0.5, y: 0, width: 0.5, height: 0.5 });
    expect(rects.get(c.id)).toEqual({ x: 0, y: 0.5, width: 1, height: 0.5 });
  });
  it('weights a column holding two windows across against a single window beside it', () => {
    // A row of [a over b] and [c d e side by side]: shares follow window counts across.
    const [p, q, r, s, t] = panes(5);
    const tree = { id: 'r', dir: 'row' as const, sizes: [0.5, 0.5], children: [
      { id: 'c1', dir: 'col' as const, sizes: [0.5, 0.5], children: [p, q] },
      { id: 'r2', dir: 'row' as const, sizes: [0.2, 0.3, 0.5], children: [r, s, t] },
    ] };
    const widths = [p, r, s, t].map((x) => leafRects(evenTree(tree)).get(x.id)!.width);
    widths.forEach((w) => expect(w).toBeCloseTo(0.25));
  });
  it('finds a divider boundary and snaps a drag onto it only when close', () => {
    const even = evenTree(lopsided);
    expect(splitBoundary(even, 'split_row', 0)).toBeCloseTo(0.5);
    expect(splitBoundary(even, 'split_row', 1)).toBeNull();
    expect(splitBoundary(even, 'missing', 0)).toBeNull();
    expect(snapFraction(0.529, 0.5)).toBe(0.5);
    expect(snapFraction(0.471, 0.5)).toBe(0.5);
    expect(snapFraction(0.535, 0.5)).toBe(0.535);
    expect(snapFraction(0.465, 0.5)).toBe(0.465);
    expect(snapFraction(0.6, 0.5)).toBe(0.6);
    expect(snapFraction(0.53, null)).toBe(0.53);
  });
  it('evens the wall when switched on and after a window is added, moved or removed, but leaves divider drags alone', () => {
    const off = { ...DEFAULT_WALL_STATE, root: lopsided };
    expect(applySnap(off, off)).toBe(off);
    const on = applySnap(off, { ...off, snap: true });
    expect(on.root && isSplit(on.root) && on.root.sizes).toEqual([0.5, 0.5]);
    // A divider drag changes sizes only: kept as dragged.
    const dragged = { ...on, root: { ...lopsided, sizes: [0.6, 0.4] }, snap: true };
    expect(applySnap(on, dragged)).toBe(dragged);
    // Adding a window changes the shape: evened again.
    const grown = { ...on, root: addPane(on.root, wallPane('terminal', 't'), 1.7) };
    const next = applySnap(on, grown);
    const counts = (n: ReturnType<typeof evenTree>) => (n && isSplit(n) ? n.sizes : []);
    expect(counts(next.root)).toEqual(counts(evenTree(grown.root)));
    // Switching off never touches the layout.
    const offAgain = { ...dragged, snap: false };
    expect(applySnap(dragged, offAgain)).toBe(offAgain);
  });
  it('saves and loads the switch, defaulting off for older walls', () => {
    expect(toWallSetting({ ...DEFAULT_WALL_STATE, snap: true }).snap).toBe(true);
    expect(loadWallState(undefined, { ...toWallSetting(DEFAULT_WALL_STATE), snap: true }).snap).toBe(true);
    expect(loadWallState(undefined, { root: null, autoAdd: true, filter: 'all', insights: { panels: {} }, watermark: 0 }).snap).toBe(false);
  });
  it('drops a filter saved before the filter left the toolbar, so no window stays hidden', () => {
    expect(loadWallState(undefined, { ...toWallSetting(DEFAULT_WALL_STATE), filter: 'terminal' }).filter).toBe('all');
  });
});

describe('autoShape', () => {
  it('fills a wide area with squarish windows and the fewest empty places', () => {
    const wide = (n: number) => autoShape(n, 1.8);
    expect(wide(1)).toEqual({ cols: 1, rows: 1 });
    expect(wide(2)).toEqual({ cols: 2, rows: 1 });
    expect(wide(3)).toEqual({ cols: 2, rows: 2 });
    expect(wide(4)).toEqual({ cols: 2, rows: 2 });
    expect(wide(5)).toEqual({ cols: 3, rows: 2 });
    expect(wide(7)).toEqual({ cols: 3, rows: 3 });
  });
});

describe('tileTree', () => {
  it('is nothing for no windows and the window itself for one', () => {
    expect(tileTree([])).toBeNull();
    const [only] = panes(1);
    expect(tileTree([only])).toBe(only);
  });
  it('tiles five windows as a row of three over a row of two, in reading order', () => {
    const root = tileTree(panes(5), 1.8);
    expect(root && isSplit(root) && root.dir).toBe('col');
    expect(extent(root)).toEqual({ across: 3, down: 2 });
    expect(refs(root)).toEqual(['c0', 'c1', 'c2', 'c3', 'c4']);
  });
  it('shares each row equally', () => {
    const root = tileTree(panes(4), 1.8);
    const rects = leafRects(root);
    for (const r of rects.values()) {
      expect(r.width).toBeCloseTo(0.5);
      expect(r.height).toBeCloseTo(0.5);
    }
  });
});

describe('addPane', () => {
  it('starts a wall with the window itself', () => {
    const [a] = panes(1);
    expect(addPane(null, a)).toBe(a);
  });
  it('appends agents as balanced sequential tiles instead of splitting the last agent', () => {
    const items = panes(7);
    let root = tileTree(items.slice(0, 6), 1.8);
    root = addPane(root, items[6], 1.8);
    expect(refs(root)).toEqual(items.map((p) => p.refId));
    const rects = leafRects(root);
    const last = rects.get(items[5].id)!;
    const added = rects.get(items[6].id)!;
    expect(added.y).toBeGreaterThan(last.y);
    expect(last.height).toBeCloseTo(added.height);
    expect(last.width).toBeGreaterThanOrEqual(1 / 3);
  });
  it('never breaks the 8×8 ceiling', () => {
    let root = tileTree(panes(1), 1.8);
    for (let i = 1; i < 80; i++) root = addPane(root, wallPane('chat', `x${i}`), 1.8);
    const { across, down } = extent(root);
    expect(across).toBeLessThanOrEqual(8);
    expect(down).toBeLessThanOrEqual(8);
  });
});

describe('filterTree', () => {
  it('lifts out the other kind', () => {
    const root = tileTree([wallPane('chat', 'a'), wallPane('terminal', 't')], 1.8);
    expect(refs(filterTree(root, 'all'))).toEqual(['a', 't']);
    expect(refs(filterTree(root, 'chat'))).toEqual(['a']);
    expect(refs(filterTree(root, 'terminal'))).toEqual(['t']);
  });
});

describe('seedWall', () => {
  it('starts two zones side by side holding the two most recent top-level chats', () => {
    const seeded = seedWall(DEFAULT_WALL_STATE, [
      chat('old', { updatedAt: 1 }), chat('new', { updatedAt: 3 }), chat('mid', { updatedAt: 2 }),
      chat('child', { updatedAt: 9, parentSessionId: 'new' } as Partial<SessionSummary>), chat('done', { updatedAt: 8, archivedAt: 8 } as Partial<SessionSummary>),
    ], 5);
    expect(seeded.root).toMatchObject({ dir: 'row', sizes: [0.5, 0.5] });
    expect(allPanes(seeded.root).map((p) => `${p.zone}:${p.kind}:${p.refId}`)).toEqual(['Zone 1:chat:new', 'Zone 2:chat:mid']);
    expect(seeded.zones).toBe(true);
    expect(seeded.activeZone).toBe(allPanes(seeded.root)[0].id);
  });
  it('leaves a zone empty for each chat it does not have', () => {
    expect(allPanes(seedWall(DEFAULT_WALL_STATE, [chat('a', { updatedAt: 1 })], 1).root).map((p) => `${p.kind}:${p.refId}`)).toEqual(['chat:a', 'zone:']);
    expect(allPanes(seedWall(DEFAULT_WALL_STATE, [], 1).root).map((p) => p.kind)).toEqual(['zone', 'zone']);
  });
});

describe('reconcileWall', () => {
  const now = 10_000;
  const seeded = seedWall(DEFAULT_WALL_STATE, [chat('a', { updatedAt: now })], now);

  it('seeds a wall that was never used from every chat, once', () => {
    const next = reconcileWall(DEFAULT_WALL_STATE, [chat('a', { updatedAt: now })], [], now);
    expect(refs(next.root)).toEqual(['a', '']);
    expect(reconcileWall(next, [chat('a', { updatedAt: now })], [], now)).toBe(next);
  });
  it('moves a wall from before zones to its two most recent agents and minimizes the rest', () => {
    const old = { ...DEFAULT_WALL_STATE, watermark: 5, root: tileTree([wallPane('chat', 'x'), wallPane('chat', 'y'), wallPane('chat', 'z'), wallPane('terminal', 't')]) };
    // `w` is newer still but was not on the board, so it stays in the panel.
    const next = reconcileWall(old, [chat('x', { updatedAt: 1 }), chat('y', { updatedAt: 3 }), chat('z', { updatedAt: 2 }), chat('w', { updatedAt: 9 })], [term('t')], now);
    expect(allPanes(next.root).map((p) => `${p.kind}:${p.refId}`)).toEqual(['chat:y', 'chat:z']);
    expect(next.zones).toBe(true);
  });
  it('empties the zone of a chat that is gone or archived, and never opens new chats by itself', () => {
    const next = reconcileWall(seeded, [chat('a', { archivedAt: 5 } as Partial<SessionSummary>), chat('b', { createdAt: now + 1 })], [], now + 5);
    expect(allPanes(next.root).map((p) => `${p.zone}:${p.kind}:${p.refId}`)).toEqual(['Zone 1:zone:', 'Zone 2:zone:']);
  });
  it('keeps an automation or training chat the person opened, and never starts a wall with one', () => {
    for (const extra of [{ taskId: 't' }, { trainingRunId: 'r' }] as Partial<SessionSummary>[]) {
      const run = chat('run', { updatedAt: now, ...extra });
      const opened = openWallPane(seeded, 'chat', 'run');
      expect(refs(opened.root)).toContain('run');
      expect(reconcileWall(opened, [chat('a'), run], [], now + 5)).toBe(opened);
      expect(refs(seedWall(DEFAULT_WALL_STATE, [run], now).root)).not.toContain('run');
    }
  });
  it('returns the same object when nothing changed', () => {
    expect(reconcileWall(seeded, [chat('a', { updatedAt: now }), chat('b', { createdAt: now + 1 })], [], now + 5)).toBe(seeded);
  });  it('marks the zone an archived chat leaves as offering a new chat in its folders (#2187)', () => {
    const next = reconcileWall(seeded, [chat('a', { archivedAt: 5, workspaceId: 'w1', supportingWorkspaceIds: ['w2', 'w1'] } as Partial<SessionSummary>)], [], now + 5);
    expect(allPanes(next.root)[0].vacatedBy).toEqual({ chatId: 'a', workspaceIds: ['w1', 'w2'] });
    // A chat that is simply gone (deleted) leaves a plain empty zone.
    expect(allPanes(reconcileWall(seeded, [], [], now + 5).root)[0].vacatedBy).toBeUndefined();
  });
  it('lets only the latest freed zone offer a new chat, and forgets it once the zone is used or emptied another way', () => {
    const wall = { ...seeded, root: startZones(['a', 'b']) };
    const first = reconcileWall(wall, [chat('a', { archivedAt: 5 } as Partial<SessionSummary>), chat('b')], [], now);
    const second = reconcileWall(first, [chat('a', { archivedAt: 5 } as Partial<SessionSummary>), chat('b', { archivedAt: 6 } as Partial<SessionSummary>)], [], now);
    expect(allPanes(second.root).map((p) => p.vacatedBy?.chatId ?? null)).toEqual([null, 'b']);
    const zone = allPanes(second.root)[1].id;
    expect(allPanes(fillZone(second.root, zone, 'chat', 'c'))[1].vacatedBy).toBeUndefined();
    expect(allPanes(clearZone(second.root, zone))[1].vacatedBy).toBeUndefined();
  });
});

describe('zones', () => {
  const two = () => startZones(['a', 'b']);
  it('names new zones after the first free number', () => {
    const root = two();
    expect(nextZoneName(root)).toBe('Zone 3');
    expect(nextZoneName(removePane(root, allPanes(root)[0].id))).toBe('Zone 1');
  });
  it('fits a new zone to the row it is added beside, evening that row out', () => {
    const root = two();
    const [, b] = allPanes(root);
    const { root: next, id } = addZone(root, { paneId: b.id, side: 'right' });
    expect(next).toMatchObject({ dir: 'row', sizes: [1 / 3, 1 / 3, 1 / 3] });
    expect(allPanes(next).map((p) => p.zone)).toEqual(['Zone 1', 'Zone 2', 'Zone 3']);
    expect(findPane(next, id!)?.kind).toBe('zone');
    // Under b only: a column of b over the new zone, a untouched.
    const below = addZone(root, { paneId: b.id, side: 'down' }).root!;
    expect(treeShape(below)).toBe(`row(${allPanes(root)[0].id},col(${b.id},${allPanes(below)[2].id}))`);
  });
  it('spans the whole side when asked', () => {
    const root = two();
    const { root: next, id } = addZone(root, { edge: 'down' });
    expect(next).toMatchObject({ dir: 'col', sizes: [0.5, 0.5] });
    expect(leafRects(next).get(id!)).toEqual({ x: 0, y: 0.5, width: 1, height: 0.5 });
  });
  it('keeps a zone when its agent leaves, and trades places rather than showing an agent twice', () => {
    const root = two();
    const [za, zb] = allPanes(root);
    const cleared = clearZone(root, za.id);
    expect(findPane(cleared, za.id)).toEqual({ id: za.id, kind: 'zone', refId: '', zone: 'Zone 1', tint: 0 });
    const filled = fillZone(cleared, za.id, 'chat', 'b');
    expect(allPanes(filled).map((p) => `${p.zone}:${p.kind}:${p.refId}`)).toEqual(['Zone 1:chat:b', 'Zone 2:zone:']);
    expect(fillZone(root, zb.id, 'chat', 'b')).toBe(root);
  });
  it('opens an agent into the active zone, else the first empty one', () => {
    const start = two();
    const root = clearZone(start, allPanes(start)[0].id)!;
    const [z1, z2] = allPanes(root);
    expect(targetZone({ root, activeZone: z2.id })).toBe(z2.id);
    expect(targetZone({ root, activeZone: 'gone' })).toBe(z1.id);
    expect(targetZone({ root: null, activeZone: null })).toBeNull();
  });
  it('shows an agent already on the board in its own zone instead of moving it', () => {
    const root = two();
    const [z1, z2] = allPanes(root);
    const state = { ...DEFAULT_WALL_STATE, root, zones: true, activeZone: z1.id, hero: 'a', layout: { ...DEFAULT_WALL_STATE.layout, mode: 'grid' as const } };
    const shown = openWallPane(state, 'chat', 'b');
    expect(shown.root).toBe(root);
    expect(shown.activeZone).toBe(z2.id);
    // One not on the board still goes into the active zone.
    const opened = openWallPane(state, 'chat', 'c');
    expect(allPanes(opened.root).map((p) => p.refId)).toEqual(['c', 'b']);
  });
  it('colours each zone, keeps the colour through a swap, and fills in walls saved before colours', () => {
    const root = two();
    const [z1, z2] = allPanes(root);
    expect([...zoneTints(root).values()]).toEqual([0, 1]);
    expect(nextZoneTint(root)).toBe(2);
    expect(addZone(root, { edge: 'right' }).root && allPanes(addZone(root, { edge: 'right' }).root).map((p) => p.tint)).toEqual([0, 1, 2]);
    // The colour belongs to the zone, not the agent in it.
    const swapped = fillZone(root, z1.id, 'chat', 'b');
    expect(agentZoneTints(swapped)).toEqual(new Map([['b', 0], ['a', 1]]));
    const renamed = renameZone(root, z2.id, '  Backend ');
    expect(allPanes(renamed).map((p) => p.zone)).toEqual(['Zone 1', 'Backend']);
    expect(renameZone(root, z2.id, '   ')).toBe(root);
    expect(nextZoneName(renamed)).toBe('Zone 2');
    const recoloured = setZoneTint(root, z2.id, 4);
    expect(agentZoneTints(recoloured).get('b')).toBe(4);
    expect(nextZoneTint(recoloured)).toBe(1);
    // A wall from before colours: tints are dealt out in reading order, the same every time.
    const legacy = { ...root, children: allPanes(root).map(({ tint: _, ...p }) => p) };
    expect([...zoneTints(legacy).values()]).toEqual([0, 1]);
  });
});

describe('persistence', () => {
  const memory = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };

  it('round-trips a wall and never mints a restored id again', () => {
    const storage = memory();
    const state = seedWall(DEFAULT_WALL_STATE, [chat('a', { updatedAt: 1 }), chat('b', { updatedAt: 1 })], 1);
    saveWallState(storage, state);
    const loaded = loadWallState(storage);
    expect(loaded.root).toEqual(state.root);
    const fresh = wallPane('chat', 'z');
    expect(allPanes(loaded.root).some((p) => p.id === fresh.id)).toBe(false);
  });
  it('carries the previous grid over as a tiled wall with monitors', () => {
    const storage = memory();
    storage.setItem(LEGACY_GRID_KEY, JSON.stringify({ cells: [{ kind: 'chat', refId: 'a' }, { kind: 'terminal', refId: 't' }], autoAdd: false, filter: 'chat', insights: { show: true, panels: { models: true } }, watermark: 77 }));
    const loaded = loadWallState(storage);
    expect(allPanes(loaded.root).map((p) => `${p.kind}:${p.refId}`)).toEqual(['chat:a', 'terminal:t']);
    expect(loaded.dock.monitors.running).toBe(true);
    // Its insights box had no monitor to become once Insights retired (2026-11-09).
    expect(loaded.dock.monitors).not.toHaveProperty('insights');
    expect(loaded.autoAdd).toBe(false);
    // The filter control is gone, so a saved filter would hide windows for good.
    expect(loaded.filter).toBe('all');
    expect(loaded).not.toHaveProperty('insights');
    expect(loaded.watermark).toBe(77);
  });
  it('leaves the panels out when the grid had hidden its insights box', () => {
    const migrated = migrateGridState({ cells: [{ kind: 'chat', refId: 'a' }], insights: { show: false } });
    expect(allPanes(migrated!.root).map((p) => p.kind)).toEqual(['chat']);
    expect(migrated!.dock.monitors.running).toBe(false);
  });
  it('tolerates a damaged entry and an unknown kind', () => {
    const storage = memory();
    storage.setItem(WALL_STATE_KEY, '{nope');
    expect(loadWallState(storage)).toEqual(DEFAULT_WALL_STATE);
    storage.setItem(WALL_STATE_KEY, JSON.stringify({ root: { id: 'split_1', dir: 'row', children: [{ id: 'pane_2', kind: 'pr', refId: 'x' }, { id: 'pane_3', kind: 'chat', refId: 'a' }], sizes: [0.5, 0.5] } }));
    const loaded = loadWallState(storage);
    expect(allPanes(loaded.root).map((p) => p.refId)).toEqual(['a']);
  });
  it("keeps a plugin's panel by its surface id, even while the plugin is off (#4332)", () => {
    const storage = memory();
    storage.setItem(WALL_STATE_KEY, JSON.stringify({ root: { id: 'split_1', dir: 'row', children: [{ id: 'pane_2', kind: 'com.example.gpu:wall', refId: '' }, { id: 'pane_3', kind: 'chat', refId: 'a' }, { id: 'pane_4', kind: 'nothing:', refId: '' }], sizes: [0.3, 0.4, 0.3] } }));
    const loaded = loadWallState(storage);
    expect(allPanes(loaded.root).map((p) => p.kind)).toEqual(['com.example.gpu:wall', 'chat']);
  });
});

describe('the surface registry', () => {
  it('draws the dock from the registry, in its order', () => {
    expect(MONITORS.map((m) => m.key)).toEqual(['running', 'hardware', 'utilization', 'budget', 'git']);
    expect(MONITORS[0]).toEqual({ key: 'running', label: 'Running', blurb: 'What Nekko is running and which chat started it' });
  });
});

describe('the setting', () => {
  const memory = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };
  it('wins over the browser copy, which stays the fallback', () => {
    const storage = memory();
    const local = seedWall(DEFAULT_WALL_STATE, [chat('local', { updatedAt: 1 })], 1);
    saveWallState(storage, local);
    const shared = seedWall(DEFAULT_WALL_STATE, [chat('shared', { updatedAt: 1 })], 2);
    expect(allPanes(loadWallState(storage, toWallSetting(shared)).root).map((p) => p.refId)).toContain('shared');
    expect(allPanes(loadWallState(storage, null).root).map((p) => p.refId)).toContain('local');
  });
  it('round-trips through the setting shape', () => {
    const state = seedWall({ ...DEFAULT_WALL_STATE, autoAdd: false, snap: true, zonesIntro: true }, [chat('a', { updatedAt: 1 })], 5);
    const back = loadWallState(undefined, toWallSetting(state));
    expect(back).toEqual(state);
  });
});

describe('ribbonItems', () => {
  const approval = (command?: string): PendingInput =>
    ({ sessionId: 'a', approval: { call: { id: 'c1', name: 'run_command', input: command ? { command } : {} }, reason: 'shell', severity: 'medium', requestedAt: 1 } }) as unknown as PendingInput;
  const question = (): PendingInput => ({ sessionId: 'q', question: { id: 'q1', questions: [] } }) as unknown as PendingInput;

  it('lists each waiting chat once, with the command an approval wants to run', () => {
    const items = ribbonItems([chat('a', { title: 'Ship it' }), chat('q', { title: 'Retry policy' }), chat('idle')], { a: approval('git push -u origin cc'), q: question() });
    expect(items).toEqual([
      { sessionId: 'a', title: 'Ship it', blocked: 'approval', what: 'git push -u origin cc', command: true },
      { sessionId: 'q', title: 'Retry policy', blocked: 'question', what: 'asked you a question', command: false },
    ]);
  });
  it('falls back to the tool name, shortens a long command, and skips archived chats', () => {
    const long = 'x'.repeat(80);
    const items = ribbonItems([chat('a'), chat('b'), chat('z', { archivedAt: 9 } as Partial<SessionSummary>)], { a: approval(), b: approval(long), z: question() });
    expect(items.map((i) => i.what)).toEqual(['run_command', `${'x'.repeat(47)}…`]);
  });
});

describe('wall preferences and panel migration', () => {
  const restore = (saved: unknown) => loadWallState({ getItem: () => JSON.stringify(saved) });
  const a = { id: 'pane_a', kind: 'chat', refId: 'a' };
  const b = { id: 'pane_b', kind: 'terminal', refId: 'b' };
  it('exports the dock descriptors and fresh defaults without tree panels', () => {
    expect(WALL_KINDS).toEqual(['chat', 'terminal', 'browser', 'files', 'file']);
    expect(MONITORS.map(p => p.key)).toEqual(Object.keys(DEFAULT_MONITORS_DOCK.monitors));
    expect(DEFAULT_MONITORS_DOCK).toEqual({ side: 'right', show: true, simpleShow: false,
      monitorOrder: MONITORS.map(p => p.key),
      minimized: { running: false, utilization: false, budget: false, hardware: false, git: false },
      monitors: { running: true, utilization: true, budget: true, hardware: true, git: true } });
    expect(DEFAULT_WALL_STATE.hero).toBeNull();
    expect(DEFAULT_WALL_STATE.folded).toEqual({});
  });
  it('clamps finite dimensions and rejects malformed persisted values', () => {
    // A wall saved in the retired Grid mode opens as Dynamic with Fixed grid on.
    expect(sanitizeWallLayout({ mode: 'fixed', cols: 99, rows: -2 })).toEqual({ mode: 'grid', fixedGrid: true });
    expect(sanitizeWallLayout({ mode: 'focus', fixedGrid: 'yes' })).toEqual({ mode: 'focus', fixedGrid: false });
    expect(sanitizeWallLayout({ mode: 'other' })).toEqual(DEFAULT_WALL_LAYOUT);
    expect(sanitizeMonitorsDock({ side: 'other', show: 0, minimized: 'yes', panels: { insights: true, budget: false, vitals: true, hardware: 0, alien: true } }))
      .toEqual({ ...DEFAULT_MONITORS_DOCK, monitors: { ...DEFAULT_MONITORS_DOCK.monitors, budget: false } });
    for (const side of ['right', 'left', 'top', 'bottom']) expect(sanitizeMonitorsDock({ side }).side).toBe(side);
    for (const watermark of [-1, '10', null]) expect(restore({ watermark }).watermark).toBe(0);
    const state = restore({ autoAdd: 'false', hero: 42, folded: { a: true, b: false, c: 1, '': true } });
    expect(state.autoAdd).toBe(true);
    expect(state.hero).toBeNull();
    expect(state.folded).toEqual({ a: true, b: false });
    expect(restore(null)).toEqual(DEFAULT_WALL_STATE);
    expect(sanitizeMonitorsDock([])).toEqual(DEFAULT_MONITORS_DOCK);
  });
  it('reads docks saved before monitors were renamed from panels', () => {
    const legacy = sanitizeMonitorsDock({ panels: { automations: false, budget: false }, panelOrder: ['budget', 'hardware'] });
    expect(legacy.monitors).toEqual({ ...DEFAULT_MONITORS_DOCK.monitors, running: false, budget: false });
    expect(legacy.monitorOrder?.slice(0, 2)).toEqual(['budget', 'hardware']);
    expect(legacy).not.toHaveProperty('panels');
    expect(legacy).not.toHaveProperty('panelOrder');
    // The new names win when both are present.
    expect(sanitizeMonitorsDock({ monitors: { budget: true }, panels: { budget: false } }).monitors.budget).toBe(true);
  });
  it('sanitizes minimization independently for known monitors without mutating defaults', () => {
    const minimized = { utilization: true, budget: false, insights: true, hardware: 1, alien: true };
    const dock = sanitizeMonitorsDock({ panels: { utilization: false }, minimized });
    // The retired Insights monitor drops out with the unknown keys.
    expect(dock.minimized).toEqual({ ...DEFAULT_MONITORS_DOCK.minimized, utilization: true });
    expect(dock.monitors.utilization).toBe(false);
    expect(dock.minimized).not.toBe(DEFAULT_MONITORS_DOCK.minimized);
    dock.minimized.running = true;
    expect(DEFAULT_MONITORS_DOCK.minimized.running).toBe(false);
    expect(minimized).toEqual({ utilization: true, budget: false, insights: true, hardware: 1, alien: true });
    for (const invalid of [true, false, null, 'yes', [], { utilization: 'yes' }]) {
      expect(sanitizeMonitorsDock({ minimized: invalid }).minimized).toEqual(DEFAULT_MONITORS_DOCK.minimized);
    }
  });
  it('persists companion folding per session without removing or folding chat panes', () => {
    const root = tileTree([wallPane('chat', 'a'), wallPane('chat', 'b')]);
    const state = restore({ root, folded: { a: true, b: false } });
    expect(state.folded).toEqual({ a: true, b: false });
    expect(state.root).toEqual(root);
    expect(refs(state.root)).toEqual(['a', 'b']);
    expect(loadWallState(undefined, toWallSetting(state))).toEqual(state);
  });
  it('turns a dock saved with Local models or Automations into one with Running in their place', () => {
    // Either on: Running is on, where the first of them sat.
    const one = sanitizeMonitorsDock({ monitors: { localModels: false, automations: true, budget: true }, monitorOrder: ['budget', 'automations', 'hardware', 'localModels'] });
    expect(one.monitors.running).toBe(true);
    expect(one.monitorOrder).toEqual(['budget', 'running', 'hardware', 'utilization', 'git']);
    expect(one.monitors).not.toHaveProperty('automations');
    expect(one.monitors).not.toHaveProperty('localModels');
    // Both off: Running stays off. Minimized only if every saved one was.
    const off = sanitizeMonitorsDock({ monitors: { localModels: false, automations: false }, minimized: { localModels: true, automations: false } });
    expect(off.monitors.running).toBe(false);
    expect(off.minimized.running).toBe(false);
    expect(sanitizeMonitorsDock({ monitors: { localModels: true }, minimized: { localModels: true } }).minimized.running).toBe(true);
    // A dock saved with Running keeps its own choice.
    expect(sanitizeMonitorsDock({ monitors: { running: false, localModels: true } }).monitors.running).toBe(false);
  });
  it('removes old panel leaves, enables the Running monitor and preserves relative sizes', () => {
    const saved = { root: { id: 'split_c', dir: 'row', children: [a,
      { id: 'pane_d', kind: 'automations', refId: 'automations' }, b,
      { id: 'pane_e', kind: 'insights', refId: 'insights' }], sizes: [0.2, 0.3, 0.4, 0.1] },
      dock: { show: false, monitors: { running: false } } };
    const state = restore(saved);
    expect(state.root).toMatchObject({ id: 'split_c', dir: 'row', children: [a, b] });
    if (!state.root || !isSplit(state.root)) throw new Error('Expected split');
    expect(state.root.sizes[0]).toBeCloseTo(1 / 3);
    expect(state.root.sizes[1]).toBeCloseTo(2 / 3);
    expect(state.dock.monitors.running).toBe(true);
    expect(state.dock.monitors).not.toHaveProperty('insights');
    expect(state.dock.show).toBe(false);
    expect(saved.dock.monitors.running).toBe(false);
    expect(loadWallState(undefined, toWallSetting(state))).toEqual(state);
  });
  it('collapses panel-only branches without changing intact nested trees', () => {
    const nested = { id: 'split_f', dir: 'col', children: [a, b], sizes: [0.25, 0.75] };
    const state = restore({ root: { id: 'split_g', dir: 'row', children: [nested,
      { id: 'pane_h', kind: 'insights', refId: 'insights' }], sizes: [0.7, 0.3] } });
    expect(state.root).toEqual(nested);
    expect(restore({ root: { id: 'pane_i', kind: 'insights', refId: 'insights' } }).root).toBeNull();
  });
  it('round-trips every new preference through local and shared persistence', () => {
    const state = { ...DEFAULT_WALL_STATE, layout: { mode: 'focus' as const, fixedGrid: true },
      dock: { ...DEFAULT_MONITORS_DOCK, side: 'bottom' as const, show: false,
        minimized: { ...DEFAULT_MONITORS_DOCK.minimized, utilization: true, budget: true } },
      hero: 'session-a', folded: { 'session-a': true, 'session-b': false } };
    let raw = '';
    saveWallState({ setItem: (_, value) => { raw = value; } }, state);
    expect(loadWallState({ getItem: () => raw })).toEqual(state);
    expect(loadWallState(undefined, toWallSetting(state))).toEqual(state);
  });
});

 describe('agent tab placement', () => {
  it('persists each choice and defaults invalid values to top', () => {
    for (const tabs of ['top', 'left', 'hidden'] as const) {
      const state = { ...DEFAULT_WALL_STATE, tabs };
      expect(loadWallState(undefined, toWallSetting(state)).tabs).toBe(tabs);
      let raw = '';
      saveWallState({ setItem: (_, value) => { raw = value; } }, state);
      expect(loadWallState({ getItem: () => raw }).tabs).toBe(tabs);
    }
    expect(loadWallState({ getItem: () => JSON.stringify({ tabs: 'invalid' }) }).tabs).toBe('top');
  });
});

describe('agent panel preferences', () => {
  it('persists close, defaulting to a shown panel', () => {
    for (const agentPanel of [{ show: false }, { show: true }] as const) {
      const state = { ...DEFAULT_WALL_STATE, agentPanel };
      expect(loadWallState(undefined, toWallSetting(state)).agentPanel).toEqual(agentPanel);
      let raw = '';
      saveWallState({ setItem: (_, value) => { raw = value; } }, state);
      expect(loadWallState({ getItem: () => raw }).agentPanel).toEqual(agentPanel);
    }
    expect(loadWallState({ getItem: () => JSON.stringify({ agentPanel: { show: 'no' } }) }).agentPanel).toEqual(DEFAULT_AGENT_PANEL);
    expect(readAgentPanel(undefined)).toEqual({ show: true });
  });
  it('drops the retired row orientation from a saved wall', () => {
    expect(loadWallState({ getItem: () => JSON.stringify({ agentPanel: { show: true, orientation: 'horizontal' } }) }).agentPanel).toEqual({ show: true });
  });
});

describe('replaceWallChat', () => {
  it('puts the new chat in the same window, whichever zone is active', () => {
    let state = openWallPane({ ...DEFAULT_WALL_STATE, root: null }, 'chat', 'a');
    const spot = addZone(state.root, { edge: 'right' });
    state = openWallPane({ ...state, root: spot.root, activeZone: spot.id }, 'chat', 'b');
    const window = zoneOf(state.root, 'chat', 'a');
    const next = replaceWallChat({ ...state, hero: 'a', folded: { a: true } }, 'a', 'a2');
    expect(zoneOf(next.root, 'chat', 'a2')).toBe(window);
    expect(zoneOf(next.root, 'chat', 'a')).toBeNull();
    expect(allPanes(next.root)).toHaveLength(allPanes(state.root).length);
    expect(next).toMatchObject({ hero: 'a2', activeZone: window, folded: { a2: true } });
    expect(replaceWallChat(state, 'gone', 'x')).toBe(state);
  });
});
