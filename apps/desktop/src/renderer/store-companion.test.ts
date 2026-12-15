import { beforeEach, describe, expect, it, vi } from 'vitest';
import { allPanes } from './layout.js';

vi.hoisted(() => {
  (globalThis as { window?: unknown }).window = { innerWidth: 1280, addEventListener() {} };
});
const { useStore } = await import('./store.js');

const chatWorkspace = { id: 'ws_a', anchor: { kind: 'chat' as const, refId: 'chat_a' }, root: { id: 'pane_a', kind: 'chat' as const, refId: 'chat_a' }, activePaneId: 'pane_a' };

beforeEach(() => {
  useStore.setState({ view: 'command', workspaces: [chatWorkspace], activeWorkspaceId: null, activeSessionId: null });
});

describe('wall companions', () => {
  it.each([['diff', 'chat_a'], ['browser', 'about:blank'], ['files', ''], ['notes', 'chat_a']] as const)('opens %s beside the chat without leaving the Agent board', (kind, refId) => {
    expect(useStore.getState().openCompanion('chat_a', kind)).toBe(true);
    const s = useStore.getState();
    expect(s.view).toBe('command');
    expect(s.activeWorkspaceId).toBeNull();
    const panes = allPanes(s.workspaces[0].root);
    expect(panes.map((p) => [p.kind, p.refId])).toEqual([['chat', 'chat_a'], [kind, refId]]);
  });
  it('keeps one of each per chat', () => {
    useStore.getState().openCompanion('chat_a', 'browser');
    expect(useStore.getState().openCompanion('chat_a', 'browser')).toBe(true);
    expect(allPanes(useStore.getState().workspaces[0].root).filter((p) => p.kind === 'browser')).toHaveLength(1);
  });
  it('keeps one notes panel per chat, each pointing at its own chat', () => {
    useStore.getState().openCompanion('chat_a', 'notes');
    expect(useStore.getState().openCompanion('chat_a', 'notes')).toBe(true);
    expect(useStore.getState().openCompanion('chat_b', 'notes')).toBe(true);
    const s = useStore.getState();
    const notes = s.workspaces.flatMap((w) => allPanes(w.root!)).filter((p) => p.kind === 'notes');
    expect(notes.map((p) => p.refId)).toEqual(['chat_a', 'chat_b']);
  });
  it('closes a notes panel like any companion, leaving the chat', () => {
    useStore.getState().openCompanion('chat_a', 'notes');
    const pane = allPanes(useStore.getState().workspaces[0].root).find((p) => p.kind === 'notes')!;
    useStore.getState().closePane(pane.id);
    expect(allPanes(useStore.getState().workspaces[0].root).map((p) => p.kind)).toEqual(['chat']);
  });
  it('gives a chat with no workspace one of its own, still on the wall', () => {
    expect(useStore.getState().openCompanion('chat_b', 'diff')).toBe(true);
    const s = useStore.getState();
    expect(s.view).toBe('command');
    const ws = s.workspaces.find((w) => w.anchor.refId === 'chat_b')!;
    expect(allPanes(ws.root).map((p) => p.kind)).toEqual(['chat', 'diff']);
  });
});
