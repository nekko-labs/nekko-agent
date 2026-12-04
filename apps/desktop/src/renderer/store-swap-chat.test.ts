import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (globalThis as { window?: unknown }).window = { innerWidth: 1280, addEventListener() {} };
});

const { useStore } = await import('./store.js');

describe('swapChat (a synced copy opens as its live chat, #3795)', () => {
  it('puts the new chat wherever the copy was open, with its draft', () => {
    useStore.setState({
      activeSessionId: 'old',
      draftBySession: { old: 'fix the build' },
      workspaces: [
        { id: 'ws_a', anchor: { kind: 'chat', refId: 'old' }, root: { id: 'p_a', kind: 'chat', refId: 'old' }, activePaneId: 'p_a' },
        {
          id: 'ws_b', anchor: { kind: 'terminal', refId: 't1' }, activePaneId: 'p_t',
          root: { id: 'split', dir: 'row', children: [{ id: 'p_t', kind: 'terminal', refId: 't1' }, { id: 'p_c', kind: 'chat', refId: 'old' }], sizes: [0.5, 0.5] },
        },
        { id: 'ws_c', anchor: { kind: 'chat', refId: 'other' }, root: { id: 'p_o', kind: 'chat', refId: 'other' }, activePaneId: 'p_o' },
      ] as never,
    });
    const untouched = useStore.getState().workspaces[2];
    useStore.getState().swapChat('old', '@c1:new');
    const s = useStore.getState();
    expect(s.workspaces[0]).toMatchObject({ anchor: { refId: '@c1:new' }, root: { id: 'p_a', refId: '@c1:new' } });
    expect(JSON.stringify(s.workspaces[1])).toContain('"id":"p_c","kind":"chat","refId":"@c1:new"');
    expect(s.workspaces[1].anchor).toEqual({ kind: 'terminal', refId: 't1' });
    expect(s.workspaces[2]).toBe(untouched);
    expect(s.draftBySession['@c1:new']).toBe('fix the build');
    expect(s.activeSessionId).toBe('@c1:new');
  });
});
