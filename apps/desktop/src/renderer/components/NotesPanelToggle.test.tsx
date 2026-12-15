// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useStore } from '../store.js';
import { allPanes } from '../layout.js';
import { useWallLogs } from '../wallLogs.js';
import { AgentCompanionButtons } from './AgentCompanionButtons.js';

// The header button opens the notes panel beside the chat, and on the Agents wall it
// toggles the drawer. Closing is the panel's own close control (Chat view) or a second
// click on the button (wall).

const chatWorkspace = (chat: string) => ({ id: `ws_${chat}`, anchor: { kind: 'chat' as const, refId: chat }, root: { id: `pane_${chat}`, kind: 'chat' as const, refId: chat }, activePaneId: `pane_${chat}` });

let container: HTMLDivElement;
let root: Root;

const notesButton = () => container.querySelector('[data-agent-companion="notes"]') as HTMLButtonElement;
const press = async () => { await act(async () => { notesButton().click(); }); };

// jsdom has no SVG animation timeline, and the header's animated icons drive one.
const svg = SVGElement.prototype as unknown as Record<string, unknown>;
for (const name of ['pauseAnimations', 'unpauseAnimations', 'setCurrentTime', 'getCurrentTime', 'animationsPaused']) svg[name] ??= () => (name === 'animationsPaused' ? false : 0);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  useStore.setState({ view: 'command', workspaces: [chatWorkspace('chat_a')], activeWorkspaceId: null, activeSessionId: null });
  useWallLogs.setState({ sessionId: null, kind: 'logs', closing: false });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

describe('notes panel from the chat header', () => {
  it('opens beside the chat in the Chat view, once, and offers a Notes button', async () => {
    await act(async () => { root.render(<AgentCompanionButtons sessionId="chat_a" changeCount={0} commandCenter={false} compact={false} />); });
    expect(notesButton()).not.toBeNull();
    expect(notesButton().getAttribute('aria-label')).toBe('Notes');
    await press();
    await press();
    const notes = allPanes(useStore.getState().workspaces[0].root).filter((p) => p.kind === 'notes');
    expect(notes.map((p) => p.refId)).toEqual(['chat_a']);
  });

  it('closes from the panel\'s own close control in the Chat view', async () => {
    await act(async () => { root.render(<AgentCompanionButtons sessionId="chat_a" changeCount={0} commandCenter={false} compact={false} />); });
    await press();
    const pane = allPanes(useStore.getState().workspaces[0].root).find((p) => p.kind === 'notes')!;
    await act(async () => { useStore.getState().closePane(pane.id); });
    expect(allPanes(useStore.getState().workspaces[0].root).some((p) => p.kind === 'notes')).toBe(false);
  });

  it('opens the wall drawer on Notes, and a second click closes it', async () => {
    await act(async () => { root.render(<AgentCompanionButtons sessionId="chat_a" changeCount={0} commandCenter compact={false} />); });
    await press();
    expect(useWallLogs.getState()).toMatchObject({ sessionId: 'chat_a', kind: 'notes', closing: false });
    await press();
    expect(useWallLogs.getState()).toMatchObject({ sessionId: 'chat_a', kind: 'notes', closing: true });
  });
});
