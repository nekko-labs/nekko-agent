import React, { useState } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { PaneFrame, targetAt } from './PaneFrame.js';
import { SplitCompass } from './SplitCompass.js';
import { ContextAction, ContextMenu } from './ContextMenu.js';
import { confirmDeletion } from './DeleteConfirmation.js';
import { ArchiveIcon, CloseIcon, TrashIcon } from '../icons.js';
import { WINDOW_HOTKEYS } from '../window-shortcuts.js';

const state = vi.hoisted(() => ({
  settings: null as { chatPaneAction?: 'complete' | 'delete' } | null,
  archiveChat: vi.fn(),
  deleteChatForever: vi.fn(),
  discardDraftChat: vi.fn(),
  /** Ids the mocked isDraftChat reports as chats nothing has been sent in. */
  drafts: [] as string[],
  sessions: [],
}));
vi.mock('../store.js', () => ({
  useStore: Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => ({ refreshTerminals: vi.fn(), pushToast: vi.fn() }) }),
  isDraftChat: (_sessions: unknown, id: string) => state.drafts.includes(id),
}));
vi.mock('./DeleteConfirmation.js', () => ({ confirmDeletion: vi.fn().mockResolvedValue(false) }));
vi.mock('../window-shortcuts.js', async (original) => ({ ...await original<typeof import('../window-shortcuts.js')>(), registerWindow: vi.fn(), focusWindow: vi.fn() }));
vi.mock('react', async (original) => {
  const actual = await original<typeof import('react')>();
  return { ...actual, useState: vi.fn(actual.useState), useRef: () => ({ current: null }), useEffect: vi.fn() };
});

afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); state.settings = null; state.drafts = []; });

/** Inspect frame elements and invoke their actual event handlers without a DOM. */
function frame(kind: 'chat' | 'terminal' = 'chat', menu = false, refId = 'session-1', onMinimize?: () => void, focusAction?: React.ReactNode) {
  vi.mocked(useState).mockImplementation((initial?: unknown) => [initial, vi.fn()] as never);
  vi.mocked(useState).mockReturnValueOnce([null, vi.fn()]);
  vi.mocked(useState).mockReturnValueOnce([menu ? { x: 10, y: 20 } : null, vi.fn()]);
  const onClose = vi.fn();
  const tree = PaneFrame({
    pane: { id: 'pane-1', kind, refId }, title: 'My chat', icon: null,
    isActive: true, dragging: null, canSplit: () => true, onSplit: vi.fn(),
    onClose, onMinimize, focusAction, onFocus: vi.fn(), onDragStart: vi.fn(), onDragEnd: vi.fn(), onDrop: vi.fn(), children: null,
  });
  const elements: React.ReactElement<Record<string, any>>[] = [];
  const walk = (node: React.ReactNode) => {
    React.Children.forEach(node, (child) => {
      if (!React.isValidElement<Record<string, any>>(child)) return;
      elements.push(child);
      walk(child.props.children);
    });
  };
  walk(tree);
  return { elements, onClose, button: elements.find((e) => e.type === 'button')! };
}

describe('pane lifecycle controls', () => {
  it('removes the add/split control and its popover from agent chats only', () => {
    expect(frame('chat').elements.some(e => e.type === SplitCompass)).toBe(false);
    expect(frame('terminal').elements.some(e => e.type === SplitCompass)).toBe(true);
  });
  it('keeps Focus immediately beside Minimize', () => {
    const { elements } = frame('chat', false, 'session-1', vi.fn(), <button aria-label="Focus My chat" />);
    expect(elements.filter(e => e.type === 'button').map(e => e.props['aria-label'])).toEqual(['Focus My chat', 'Minimize My chat', 'Archive My chat', 'Close My chat']);
  });
  it.each([false, true])('only closes a terminal process after confirmation (%s)', async (approved) => {
    vi.mocked(confirmDeletion).mockResolvedValueOnce(approved);
    const closeTerminal = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window', { nekko: { closeTerminal } });
    const { button, onClose } = frame('terminal', false, 'terminal-1');
    await button.props.onClick();
    expect(confirmDeletion).toHaveBeenCalledWith(expect.stringContaining('no terminal archive'));
    expect(closeTerminal).toHaveBeenCalledTimes(approved ? 1 : 0);
    expect(onClose).toHaveBeenCalledTimes(approved ? 1 : 0);
    if (approved) expect(closeTerminal).toHaveBeenCalledWith('terminal-1');
  });

  it('places wall minimize immediately before Archive without archiving or deleting', () => {
    const minimize = vi.fn();
    const { elements } = frame('chat', false, 'session-1', minimize);
    const buttons = elements.filter((e) => e.type === 'button');
    expect(buttons.map((e) => e.props['aria-label'])).toEqual(['Minimize My chat', 'Archive My chat', 'Close My chat']);
    buttons[0].props.onClick();
    expect(minimize).toHaveBeenCalledOnce();
    expect(state.archiveChat).not.toHaveBeenCalled();
    expect(state.deleteChatForever).not.toHaveBeenCalled();
  });

  it('exposes board-only minimize on terminal windows', () => {
    const minimize = vi.fn();
    const closeTerminal = vi.fn();
    vi.stubGlobal('window', { nekko: { closeTerminal } });
    const { elements } = frame('terminal', false, 'terminal-1', minimize);
    elements.find((e) => e.props['aria-label'] === 'Minimize My chat')!.props.onClick();
    expect(minimize).toHaveBeenCalledOnce();
    expect(closeTerminal).not.toHaveBeenCalled();
  });
  it.each([undefined, 'complete'] as const)('defaults chats to Archive, not Close (stored %s)', (stored) => {
    state.settings = stored ? { chatPaneAction: stored } : null;
    const { button, onClose } = frame();
    expect(button.props['aria-label']).toBe('Archive My chat');
    // The label follows the platform (Cmd on a Mac, Ctrl elsewhere); window-shortcuts.test.ts covers both.
    expect(button.props.title).toBe(`Archive this chat (${WINDOW_HOTKEYS.archive})`);
    // The control wears the archive glyph, not an X: it archives, never deletes (#3021).
    expect(React.Children.toArray(button.props.children).some((c) => React.isValidElement(c) && c.type === ArchiveIcon)).toBe(true);
    button.props.onClick();
    expect(state.archiveChat).toHaveBeenCalledWith('session-1');
    expect(onClose).not.toHaveBeenCalled();
    expect(state.deleteChatForever).not.toHaveBeenCalled();
  });

  it('routes Delete through the shared store confirmation', () => {
    state.settings = { chatPaneAction: 'delete' };
    const { button } = frame();
    expect(React.Children.toArray(button.props.children).some((c) => React.isValidElement(c) && c.type === TrashIcon)).toBe(true);
    button.props.onClick();
    expect(state.deleteChatForever).toHaveBeenCalledWith('session-1');
    expect(state.archiveChat).not.toHaveBeenCalled();
  });

  it.each([undefined, 'complete', 'delete'] as const)('offers a draft chat Delete, not Archive, whatever the pane action (stored %s)', (stored) => {
    state.settings = stored ? { chatPaneAction: stored } : null;
    state.drafts = ['session-1'];
    const { button } = frame();
    expect(button.props['aria-label']).toBe('Delete My chat');
    expect(button.props.title).toBe(`Delete this empty chat (${WINDOW_HOTKEYS.delete})`);
    expect(React.Children.toArray(button.props.children).some((c) => React.isValidElement(c) && c.type === TrashIcon)).toBe(true);
    button.props.onClick();
    // Discarding asks only when unsent text is waiting; the plain delete always asks.
    expect(state.discardDraftChat).toHaveBeenCalledWith('session-1');
    expect(state.deleteChatForever).not.toHaveBeenCalled();
    expect(state.archiveChat).not.toHaveBeenCalled();
    const menu = frame('chat', true).elements.filter((e) => e.type === ContextAction);
    const labels = menu.map((e) => React.Children.toArray(e.props.children).filter((c) => typeof c === 'string').join(''));
    expect(labels).toEqual([`Delete (${WINDOW_HOTKEYS.delete})`, 'Close']);
  });

  it('opens the title-bar menu without bubbling to parent menus', () => {
    const { elements } = frame();
    const strip = elements.find((e) => e.props.draggable)!;
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 30, clientY: 40 };
    strip.props.onContextMenu(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    expect(vi.mocked(useState).mock.results[1].value[1]).toHaveBeenCalledWith({ x: 30, y: 40 });
  });

  it('gives a chat window Archive, Delete, Minimize and Close in its menu', () => {
    const { elements, onClose } = frame('chat', true, 'session-1', vi.fn());
    const items = elements.filter((e) => e.type === ContextAction);
    const labels = items.map((e) => React.Children.toArray(e.props.children).filter((c) => typeof c === 'string').join(''));
    expect(labels).toEqual([`Archive (${WINDOW_HOTKEYS.archive})`, `Delete (${WINDOW_HOTKEYS.delete})`, `Minimize (${WINDOW_HOTKEYS.minimize})`, 'Close']);
    items[0].props.onClick();
    expect(state.archiveChat).toHaveBeenCalledWith('session-1');
    items[3].props.onClick();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each([undefined, 'delete'] as const)('closes a chat with its X without archiving or deleting it (pane action %s)', (stored) => {
    state.settings = stored ? { chatPaneAction: stored } : null;
    const { elements, onClose } = frame('chat', false, 'session-1', vi.fn());
    const close = elements.filter((e) => e.type === 'button').at(-1)!;
    expect(close.props['aria-label']).toBe('Close My chat');
    expect(React.Children.toArray(close.props.children).some((c) => React.isValidElement(c) && c.type === CloseIcon)).toBe(true);
    close.props.onClick();
    expect(onClose).toHaveBeenCalledOnce();
    expect(state.archiveChat).not.toHaveBeenCalled();
    expect(state.deleteChatForever).not.toHaveBeenCalled();
  });

  it.each([['chat', '']] as const)('keeps Close for %s panes with ref %s', (kind, refId) => {
    state.settings = { chatPaneAction: 'delete' };
    const { button, elements, onClose } = frame(kind, true, refId);
    expect(button.props['aria-label']).toBe('Close My chat');
    button.props.onClick();
    expect(onClose).toHaveBeenCalledOnce();
    expect(elements.filter((e) => e.type === ContextAction).map((e) => e.props.children)).toEqual(['Close']);
    expect(state.archiveChat).not.toHaveBeenCalled();
    expect(state.deleteChatForever).not.toHaveBeenCalled();
  });
});

/** A 200×100 window at the origin, the shape most drops land on. */
const rect = { left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0 } as DOMRect;

describe('targetAt', () => {
  it('reads the nearest edge, so each corner belongs to its shorter side', () => {
    expect(targetAt(rect, 5, 50)).toBe('left');
    expect(targetAt(rect, 195, 50)).toBe('right');
    expect(targetAt(rect, 100, 5)).toBe('up');
    expect(targetAt(rect, 100, 95)).toBe('down');
  });

  it('splits the edges into four triangles rather than four bands', () => {
    // Nearer the top than the left in *fractions* of the window, even though
    // the top is further away in pixels: a wide window's bands are wide too.
    expect(targetAt(rect, 30, 10)).toBe('up');
    expect(targetAt(rect, 10, 30)).toBe('left');
  });

  it('offers a swap in the middle, which no edge could express', () => {
    // Dropping a window on the left edge of the neighbour already to its right
    // reproduces the order it was in, so "put these two the other way round"
    // needs a target of its own rather than an edge.
    expect(targetAt(rect, 100, 50)).toBe('swap');
  });

  it('keeps the edges reachable from anywhere near them', () => {
    // The swap zone is generous, but every edge stays a short move away: a
    // pointer a tenth of the way in still means the edge it is nearest.
    expect(targetAt(rect, 20, 50)).toBe('left');
    expect(targetAt(rect, 180, 50)).toBe('right');
    expect(targetAt(rect, 100, 10)).toBe('up');
    expect(targetAt(rect, 100, 90)).toBe('down');
  });

  it('survives a window that has been measured at zero size', () => {
    const empty = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0 } as DOMRect;
    expect(['up', 'down', 'left', 'right', 'swap']).toContain(targetAt(empty, 0, 0));
  });
});
