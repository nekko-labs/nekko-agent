import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../tests/browserGlobals.js';
import type { TerminalInfo } from '@nekko-agent/shared';
import { liveHook, liveStore } from '../tests/liveStore.js';
import { agentSummary, renderSidebar } from '../tests/renderSidebar.js';
import { useStore } from '../store.js';
import { useWallLogs } from '../wallLogs.js';
import { AGENT_PANEL_VIEW_KEY, DEFAULT_AGENT_PANEL_VIEW, IDLE_GROUP, NEEDS_INPUT_GROUP, terminalGroupOf, terminalStatusOf } from './agentPanelView.js';

vi.mock('../store.js', (original) => liveStore(original as never));
vi.mock('../wallLogs.js', (original) => liveHook('useWallLogs')(original as never));
vi.mock('../liveRuns.js', async (original) => ({ ...(await original<object>()), useLiveRun: () => undefined }));
vi.mock('react-dom', async (original) => ({ ...(await original<typeof import('react-dom')>()), createPortal: (node: unknown) => node }));

const terminal = (id: string, patch: Partial<TerminalInfo> = {}): TerminalInfo => ({ id, title: id, cwd: '/p', shell: '/bin/zsh', running: true, createdAt: 1, ...patch });
const chat = agentSummary('chat', { title: 'Fix login' });
const photo = agentSummary('photo', { title: 'Cat poster', chatType: 'image' });
/** The group each row sits in, in the order the groups show. */
const groupsOf = (html: string) => [...html.matchAll(/data-agent-group="([^"]+)"/g)].map((m) => m[1]);
const groupHtml = (html: string, key: string) => {
  const start = html.indexOf(`data-agent-group="${key}"`);
  const next = html.indexOf('data-agent-group="', start + 1);
  return start < 0 ? '' : html.slice(start, next < 0 ? undefined : next);
};

beforeEach(() => {
  useStore.setState({ terminals: [terminal('t1')], workspaces: [] });
  useWallLogs.setState({ sessionId: null, kind: 'logs', closing: false });
  localStorage.removeItem(AGENT_PANEL_VIEW_KEY);
});

describe('the Agents panel lists every kind of window', () => {
  it('has no window-type switcher, and keeps the view options in the header', () => {
    const html = renderSidebar({ sessions: [chat] });
    expect(html).not.toContain('role="radiogroup"');
    expect(html).not.toContain('Show windows');
    expect(html).toContain('data-agent-view-button');
    expect(html).toContain('aria-label="Refresh sync and agent activity"');
  });

  it('lists agent chats, photo chats and terminals as rows in one list', () => {
    const html = renderSidebar({ sessions: [chat, photo] });
    expect(html).toContain('Fix login');
    expect(html).toContain('Cat poster');
    expect(html).toContain('data-terminal-row="t1"');
  });

  it('puts a terminal doing nothing in Idle, last, and a busy one with the working agents', () => {
    useStore.setState({ terminals: [
      terminal('idle', { activity: { state: 'idle' } }),
      terminal('exited', { running: false }),
      terminal('busy', { activity: { state: 'running' } }),
      terminal('asks', { activity: { state: 'attention' } }),
    ] });
    const html = renderSidebar({ sessions: [chat] });
    const groups = groupsOf(html);
    expect(groups.at(-1)).toBe(IDLE_GROUP);
    const idle = groupHtml(html, IDLE_GROUP);
    expect(idle).toContain('>Idle<');
    for (const id of ['idle', 'exited']) expect(idle).toContain(`data-terminal-row="${id}"`);
    expect(idle).not.toContain('data-terminal-row="busy"');
    expect(groupHtml(html, 'status:building')).toContain('data-terminal-row="busy"');
    expect(groupHtml(html, NEEDS_INPUT_GROUP)).toContain('data-terminal-row="asks"');
    // Chats never go to Idle.
    expect(idle).not.toContain('Fix login');
  });

  it('shows Idle only while it holds a terminal, even with empty groups on', () => {
    useStore.setState({ terminals: [] });
    localStorage.setItem(AGENT_PANEL_VIEW_KEY, JSON.stringify({ ...DEFAULT_AGENT_PANEL_VIEW, showEmptyGroups: true }));
    const html = renderSidebar({ sessions: [chat] });
    expect(groupsOf(html)).toContain('status:done');
    expect(groupsOf(html)).not.toContain(IDLE_GROUP);
  });

  it('files terminals with their project when grouped by project', () => {
    localStorage.setItem(AGENT_PANEL_VIEW_KEY, JSON.stringify({ ...DEFAULT_AGENT_PANEL_VIEW, groupBy: 'project' }));
    useStore.setState({ terminals: [terminal('t1', { workspaceId: 'w' })] });
    const html = renderSidebar({ sessions: [chat] });
    expect(groupsOf(html)).not.toContain(IDLE_GROUP);
    expect(groupHtml(html, 'w')).toContain('data-terminal-row="t1"');
  });

  it('says what is missing when nothing is open', () => {
    useStore.setState({ terminals: [] });
    expect(renderSidebar({ sessions: [] })).toContain('No active agents');
  });

  it('shows skeleton rows, not the empty line, until the chat list first arrives', () => {
    useStore.setState({ terminals: [] });
    const loading = renderSidebar({ sessions: [], sessionsLoaded: false });
    expect(loading).toContain('aria-label="Loading your chats"');
    expect(loading).not.toContain('data-agent-panel-empty');
    const loaded = renderSidebar({ sessions: [] });
    expect(loaded).toContain('data-agent-panel-empty');
    expect(loaded).not.toContain('data-skeleton');
  });

  it('reads a terminal the way a chat is read', () => {
    expect(terminalStatusOf(terminal('a', { activity: { state: 'running' } }))).toBe('working');
    expect(terminalStatusOf(terminal('a', { activity: { state: 'attention' } }))).toBe('input');
    expect(terminalStatusOf(terminal('a', { activity: { state: 'idle' } }))).toBeUndefined();
    expect(terminalStatusOf(terminal('a'))).toBeUndefined();
    // An exited shell runs nothing, whatever it last said.
    expect(terminalGroupOf(terminal('a', { running: false, activity: { state: 'running' } }))).toBe(IDLE_GROUP);
  });
});
