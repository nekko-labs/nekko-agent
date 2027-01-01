import { describe, expect, it } from 'vitest';
import { DEFAULT_WALL_STATE, type CommandWallState } from './commandWall.js';
import type { WbNode, WbPane } from './layout.js';
import { followOpenings, immerse, immersed, immersiveOpenings, isImmersivePane, settleImmersed } from './immersiveView.js';

const chatA: WbPane = { id: 'p-a', kind: 'chat', refId: 'chat-a' };
const chatB: WbPane = { id: 'p-b', kind: 'chat', refId: 'chat-b' };
const root: WbNode = { id: 's1', dir: 'row', children: [chatA, chatB], sizes: [0.62, 0.38] };
const wall: CommandWallState = {
  ...DEFAULT_WALL_STATE,
  layout: { ...DEFAULT_WALL_STATE.layout, mode: 'grid' },
  hero: 'chat-b',
  root,
  agentPanel: { show: true },
  dock: { ...DEFAULT_WALL_STATE.dock, show: true, simpleShow: true },
};
const im = immerse({ key: 'design', hero: 'chat-a' });

describe('isImmersivePane', () => {
  it('takes designs, artifacts and the browser on the wall itself, never code or a folder', () => {
    expect(isImmersivePane({ kind: 'file', refId: 'C:/p/nekko-designs/checkout-design.html' })).toBe(true);
    expect(isImmersivePane({ kind: 'file', refId: '/p/reports/q3.md' })).toBe(true);
    expect(isImmersivePane({ kind: 'file', refId: '/p/shot.png' })).toBe(true);
    expect(isImmersivePane({ kind: 'browser', refId: 'about:blank' })).toBe(true);
    expect(isImmersivePane({ kind: 'file', refId: '/p/src/App.tsx' })).toBe(false);
    expect(isImmersivePane({ kind: 'files', refId: '/p' })).toBe(false);
    expect(isImmersivePane({ kind: 'diff', refId: 'chat-a' })).toBe(false);
  });
});

describe('immersiveOpenings', () => {
  it('lists wall windows first, then every companion of a chat on the wall, code and folders included (#4928)', () => {
    const page: WbPane = { id: 'p-page', kind: 'file', refId: '/p/index.html' };
    const wallRoot: WbNode = { id: 's', dir: 'row', children: [chatA, page], sizes: [0.5, 0.5] };
    const companions: Record<string, WbPane[]> = {
      'chat-a': [{ id: 'c-web', kind: 'browser', refId: 'about:blank' }, { id: 'c-dir', kind: 'files', refId: '/p' }, { id: 'c-ts', kind: 'file', refId: '/p/a.ts' }],
      'chat-z': [{ id: 'c-off', kind: 'browser', refId: 'about:blank' }],
    };
    expect(immersiveOpenings(wallRoot, (id) => companions[id] ?? [])).toEqual([
      { key: 'p-page', hero: '/p/index.html' },
      { key: 'c-web', hero: 'chat-a' },
      { key: 'c-dir', hero: 'chat-a' },
      { key: 'c-ts', hero: 'chat-a' },
    ]);
  });
});

describe('immersed', () => {
  it('shows Single agent with the opener in front and both panels away, leaving sizes alone', () => {
    const shown = immersed(wall, im);
    expect(shown.layout.mode).toBe('focus');
    expect(shown.hero).toBe('chat-a');
    expect(shown.agentPanel?.show).toBe(false);
    expect(shown.dock.show).toBe(false);
    expect(shown.dock.simpleShow).toBe(false);
    expect(shown.root).toBe(wall.root);
    // The saved wall itself is never touched.
    expect(wall.layout.mode).toBe('grid');
    expect(wall.agentPanel?.show).toBe(true);
  });

  it('is the wall itself with no immersion', () => {
    expect(immersed(wall, null)).toBe(wall);
  });
});

describe('settleImmersed', () => {
  it('keeps what the immersion holds as saved through an unrelated change', () => {
    const shown = immersed(wall, im);
    const resized: WbNode = { ...root, sizes: [0.5, 0.5] };
    const out = settleImmersed(wall, im, { ...shown, root: resized });
    expect(out.im).toBe(im);
    expect(out.wall.root).toBe(resized);
    expect(out.wall.layout).toBe(wall.layout);
    expect(out.wall.hero).toBe('chat-b');
    expect(out.wall.agentPanel).toBe(wall.agentPanel);
    expect(out.wall.dock).toBe(wall.dock);
  });

  it('changes nothing when the change is no change', () => {
    const shown = immersed(wall, im);
    expect(settleImmersed(wall, im, shown)).toEqual({ wall, im });
  });

  it('releases and keeps a panel opened on purpose, holding the rest', () => {
    const shown = immersed(wall, im);
    const out = settleImmersed(wall, im, { ...shown, dock: { ...shown.dock, show: true } });
    expect(out.im).toEqual({ ...im, monitors: false });
    expect(out.wall.dock.show).toBe(true);
    expect(immersed(out.wall, out.im).dock.show).toBe(true);
    expect(immersed(out.wall, out.im).agentPanel?.show).toBe(false);
  });

  it('keeps a layout picked on purpose', () => {
    const singleWall = { ...wall, layout: { ...wall.layout, mode: 'focus' as const } };
    const shown = immersed(singleWall, im);
    const out = settleImmersed(singleWall, im, { ...shown, layout: { ...shown.layout, mode: 'grid' } });
    expect(out.wall.layout.mode).toBe('grid');
    expect(out.im).toEqual({ ...im, mode: false });
    expect(immersed(out.wall, out.im).layout.mode).toBe('grid');
  });

  it('ends when another window is picked to show alone', () => {
    const shown = immersed(wall, im);
    const out = settleImmersed(wall, im, { ...shown, hero: 'chat-b' });
    expect(out.im).toBeNull();
    expect(out.wall.layout).toBe(wall.layout);
    expect(out.wall.agentPanel).toBe(wall.agentPanel);
    expect(out.wall.dock).toBe(wall.dock);
  });

  it('ends once nothing is held any more', () => {
    const shown = immersed(wall, { ...im, mode: false, monitors: false });
    const out = settleImmersed(wall, { ...im, mode: false, monitors: false }, { ...shown, agentPanel: { show: true } });
    expect(out.im).toBeNull();
  });
});

describe('followOpenings', () => {
  const design = { key: 'design', hero: 'chat-a' };
  const page = { key: 'browser', hero: 'chat-b' };

  it('never takes the screen for what was already open when the wall appeared', () => {
    expect(followOpenings(null, [design], null)).toBeNull();
  });

  it('takes the screen for a window that just opened, the newest winning', () => {
    expect(followOpenings(new Set(), [design], null)).toEqual(immerse(design));
    expect(followOpenings(new Set(['design']), [design, page], immerse(design))).toEqual(immerse(page));
  });

  it('gives it back when the followed window closes, and only then', () => {
    const held = immerse(design);
    expect(followOpenings(new Set(['design', 'browser']), [design], held)).toBe(held);
    expect(followOpenings(new Set(['design']), [], held)).toBeNull();
  });

  it('keeps the screen while another window beside the same agent is still open (#4928)', () => {
    const code = { key: 'code', hero: 'chat-a' };
    const held = { ...immerse(code), monitors: false };
    // The newer one closes; the older one beside chat-a takes over, what was released stays released.
    expect(followOpenings(new Set(['design', 'code']), [design], held)).toEqual({ ...held, key: 'design' });
    // A window beside another agent does not hold it.
    expect(followOpenings(new Set(['code', 'browser']), [page], held)).toBeNull();
  });
});
