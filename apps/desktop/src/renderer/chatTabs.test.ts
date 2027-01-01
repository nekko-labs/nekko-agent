import { describe, expect, it } from 'vitest';
import type { PendingInput, SessionSummary } from '@nekko-agent/shared';
import { DEFAULT_WALL_STATE, startZones, tileTree, wallAgents, wallPane, type CommandWallState } from './commandWall.js';
import { activeTabId, chatTabs, closeChatTab, moveChatTab, openChatTab, tabShortcut } from './chatTabs.js';
import { allPanes } from './layout.js';

const session = (id: string, extra: Partial<SessionSummary> = {}) => ({ id, title: `Chat ${id}`, ...extra }) as SessionSummary;
const wallOf = (ids: string[], hero: string | null = null): CommandWallState => ({ ...DEFAULT_WALL_STATE, root: tileTree(ids.map((id) => wallPane('chat', id))), hero });
const order = (w: CommandWallState) => wallAgents(w.root).map((p) => p.refId);
const key = (init: Partial<KeyboardEvent>) => ({ key: '1', ctrlKey: false, metaKey: true, shiftKey: false, altKey: false, repeat: false, isComposing: false, defaultPrevented: false, ...init });

describe('chat tabs', () => {
  it('are the wall chat windows in reading order, each with its status', () => {
    const wall = wallOf(['a', 'b', 'c', 'd']);
    const sessions = [session('a'), session('b'), session('c', { stalled: true }), session('d', { title: '' })];
    const pending = { b: { question: { id: 'q' } } } as unknown as Record<string, PendingInput>;
    const tabs = chatTabs(wall, sessions, (s) => s.id === 'a', pending);
    expect(tabs.map((t) => [t.id, t.status])).toEqual([['a', 'working'], ['b', 'input'], ['c', 'error'], ['d', 'done']]);
    expect(tabs[3].title).toBe('New chat');
  });

  it('show an armed watch as idle, and an unknown chat as a plain tab', () => {
    const tabs = chatTabs(wallOf(['a', 'gone']), [session('a', { activeWatchCount: 1 })], () => false, {});
    expect(tabs.map((t) => [t.id, t.status, t.title])).toEqual([['a', 'idle', 'Chat a'], ['gone', 'idle', 'Chat']]);
  });

  it('leave out terminals and other windows', () => {
    const wall = { ...wallOf(['a']), root: tileTree([wallPane('chat', 'a'), wallPane('terminal', 't1')]) };
    expect(chatTabs(wall, [session('a')], () => false, {}).map((t) => t.id)).toEqual(['a']);
  });

  it('show the hero, else the first', () => {
    expect(activeTabId(wallOf(['a', 'b'], 'b'))).toBe('b');
    expect(activeTabId(wallOf(['a', 'b'], 'zzz'))).toBe('a');
    expect(activeTabId(wallOf([]))).toBeNull();
  });
});

describe('reordering tabs', () => {
  it('moves a tab forward and back, the others shifting along', () => {
    const wall = wallOf(['a', 'b', 'c', 'd']);
    expect(order({ ...wall, root: moveChatTab(wall.root, 'a', 'c') })).toEqual(['b', 'c', 'a', 'd']);
    expect(order({ ...wall, root: moveChatTab(wall.root, 'd', 'b') })).toEqual(['a', 'd', 'b', 'c']);
  });

  it('keeps the windows where they are: only the chats move through them', () => {
    const wall = wallOf(['a', 'b', 'c']);
    const slots = allPanes(wall.root).map((p) => p.id);
    expect(allPanes(moveChatTab(wall.root, 'a', 'c')).map((p) => p.id)).toEqual(slots);
  });

  it('does nothing for the same tab or an unknown one', () => {
    const wall = wallOf(['a', 'b']);
    expect(moveChatTab(wall.root, 'a', 'a')).toBe(wall.root);
    expect(moveChatTab(wall.root, 'a', 'nope')).toBe(wall.root);
  });
});

describe('closing a tab', () => {
  it('removes the window, hands the page to the next tab, and leaves the other tabs alone', () => {
    const wall = wallOf(['a', 'b', 'c'], 'b');
    const next = closeChatTab(wall, 'b');
    expect(order(next)).toEqual(['a', 'c']);
    expect(next.hero).toBe('c');
  });

  it('falls back to the one before when the last tab closes', () => {
    expect(closeChatTab(wallOf(['a', 'b'], 'b'), 'b').hero).toBe('a');
  });

  it('keeps the hero when another tab closes', () => {
    const next = closeChatTab(wallOf(['a', 'b', 'c'], 'b'), 'a');
    expect(next.hero).toBe('b');
    expect(order(next)).toEqual(['b', 'c']);
  });

  it('empties the wall at the last tab, so the new-chat screen can start', () => {
    const next = closeChatTab(wallOf(['a'], 'a'), 'a');
    expect(next.root).toBeNull();
    expect(next.hero).toBeNull();
  });

  it('ignores a chat that is not open', () => {
    const wall = wallOf(['a']);
    expect(closeChatTab(wall, 'x')).toBe(wall);
  });
});

describe('opening a chat as a tab', () => {
  it('shows one that is already open without moving anything', () => {
    const wall = wallOf(['a', 'b'], 'a');
    const next = openChatTab(wall, 'b');
    expect(order(next)).toEqual(['a', 'b']);
    expect(next.hero).toBe('b');
  });

  it('adds a new tab and keeps the active one, where the board would take its zone', () => {
    const wall = { ...wallOf([], 'a'), root: startZones(['a', 'b']), zones: true, hero: 'a', activeZone: null };
    const next = openChatTab(wall, 'c');
    expect(order(next)).toEqual(['a', 'b', 'c']);
    expect(next.hero).toBe('c');
  });

  it('fills an empty zone before adding one', () => {
    const wall = { ...wallOf([]), root: startZones(['a']), zones: true };
    const next = openChatTab(wall, 'b');
    expect(allPanes(next.root)).toHaveLength(2);
    expect(order(next)).toEqual(['a', 'b']);
  });

  it('starts from an empty wall', () => {
    const next = openChatTab({ ...DEFAULT_WALL_STATE, root: null }, 'a');
    expect(order(next)).toEqual(['a']);
    expect(next.hero).toBe('a');
  });
});

describe('the tab shortcut', () => {
  it('is Cmd+1 to Cmd+9, counted from zero', () => {
    expect(tabShortcut(key({ key: '1' }))).toBe(0);
    expect(tabShortcut(key({ key: '9' }))).toBe(8);
  });

  it('leaves other chords alone', () => {
    expect(tabShortcut(key({ key: '0' }))).toBeNull();
    expect(tabShortcut(key({ metaKey: false }))).toBeNull();
    expect(tabShortcut(key({ shiftKey: true }))).toBeNull();
    expect(tabShortcut(key({ altKey: true }))).toBeNull();
    expect(tabShortcut(key({ ctrlKey: true }))).toBeNull();
    expect(tabShortcut(key({ repeat: true }))).toBeNull();
  });
});
