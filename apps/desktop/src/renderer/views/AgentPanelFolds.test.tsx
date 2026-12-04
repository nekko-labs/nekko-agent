// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AppSettings, SessionSummary } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { PROJECT, agentSummary } from '../tests/renderSidebar.js';
import {
  AgentSidebar, COLLAPSED_CLUSTERS_KEY, COLLAPSED_GROUPS_KEY, EXPANDED_ARCHIVED_KEY, EXPANDED_GROUPS_KEY, SHOW_ARCHIVED_KEY, resetAgentListScroll,
} from './WorkspacesView.js';
import { SUBAGENT_LIST_EXPANDED_KEY } from '../components/SubagentList.js';
import { AGENT_PANEL_SHOWS_KEY, AGENT_PANEL_VIEW_KEY, DEFAULT_AGENT_PANEL_VIEW } from './agentPanelView.js';
import { DEFINED_CHAT_GROUPS_KEY } from './chatGroups.js';

vi.mock('react-dom', async (original) => ({ ...(await original<typeof import('react-dom')>()), createPortal: (node: unknown) => node }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;
Element.prototype.scrollIntoView ??= () => {};
for (const k of ['pauseAnimations', 'unpauseAnimations', 'setCurrentTime']) (SVGElement.prototype as unknown as Record<string, unknown>)[k] ??= () => {};
(SVGElement.prototype as unknown as Record<string, unknown>).getCurrentTime ??= () => 0;
// Host calls never settle; a subscription's answer doubles as its unsubscribe.
const never = () => new Promise(() => {});
const hostAnswer = Object.assign(() => {}, { then: never, catch: never, finally: never });
(window as unknown as { nekko: unknown }).nekko = new Proxy({}, { get: () => () => hostAnswer });

let host: HTMLDivElement;
let root: Root | null = null;

/** Mounts the real Agents panel with `selectedId` open, as coming back to the Agents view does. */
function mount(selectedId: string | null) {
  root = createRoot(host);
  const noop = () => {};
  act(() => root!.render(<AgentSidebar onOpenChat={noop} onOpenTerminal={noop} onCreate={async () => {}} selectedId={selectedId} onClosePanel={noop} onOpenFile={noop} />));
}
function unmount() { act(() => root?.unmount()); root = null; }

const heading = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find((b) => b.textContent?.includes(name))!;

beforeEach(() => {
  for (const k of [AGENT_PANEL_VIEW_KEY, COLLAPSED_GROUPS_KEY, COLLAPSED_CLUSTERS_KEY, DEFINED_CHAT_GROUPS_KEY, SHOW_ARCHIVED_KEY, EXPANDED_GROUPS_KEY, EXPANDED_ARCHIVED_KEY, SUBAGENT_LIST_EXPANDED_KEY]) localStorage.removeItem(k);
  resetAgentListScroll();
  localStorage.setItem(AGENT_PANEL_SHOWS_KEY, 'agents');
  localStorage.setItem(DEFINED_CHAT_GROUPS_KEY, JSON.stringify([{ id: 'g_upd00001', name: 'Nekko updates', color: 2 }]));
  const sessions: SessionSummary[] = [
    agentSummary('a', { chatGroup: 'g_upd00001' }),
    agentSummary('b', { chatGroup: 'g_upd00001' }),
    agentSummary('c'),
  ];
  useStore.setState({ settings: { workspaces: [PROJECT] } as unknown as AppSettings, sessions });
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(() => { unmount(); host.remove(); });

describe('Agents panel, folds survive leaving and coming back', () => {
  it('keeps a folded chat group folded after the panel unmounts (Models, then back)', () => {
    mount(null);
    const nekko = heading('Nekko updates');
    expect(nekko.getAttribute('aria-expanded')).toBe('true');
    act(() => nekko.click());
    expect(heading('Nekko updates').getAttribute('aria-expanded')).toBe('false');
    unmount();
    mount(null);
    expect(heading('Nekko updates').getAttribute('aria-expanded')).toBe('false');
  });

  it('does not reopen the folded chat group holding the open chat on coming back', () => {
    mount('a');
    act(() => heading('Nekko updates').click());
    expect(heading('Nekko updates').getAttribute('aria-expanded')).toBe('false');
    unmount();
    mount('a');
    expect(heading('Nekko updates').getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps a folded panel group folded, even with its chat open', () => {
    mount('c');
    const group = heading('Done');
    expect(group.getAttribute('aria-expanded')).toBe('true');
    act(() => group.click());
    unmount();
    mount('c');
    expect(heading('Done').getAttribute('aria-expanded')).toBe('false');
  });

  it('still opens the fold when another chat inside it is opened', () => {
    mount('c');
    act(() => heading('Nekko updates').click());
    expect(heading('Nekko updates').getAttribute('aria-expanded')).toBe('false');
    act(() => root!.render(<AgentSidebar onOpenChat={() => {}} onOpenTerminal={() => {}} onCreate={async () => {}} selectedId="a" onClosePanel={() => {}} onOpenFile={() => {}} />));
    expect(heading('Nekko updates').getAttribute('aria-expanded')).toBe('true');
  });
});

describe('Agents panel, everything else sticks too', () => {
  const sessionsOf = (list: SessionSummary[]) => useStore.setState({ sessions: list });

  it("keeps a group past its Show more after coming back", () => {
    sessionsOf(Array.from({ length: 30 }, (_, i) => agentSummary(`m${i}`, { updatedAt: i })));
    mount(null);
    const more = () => host.querySelector<HTMLButtonElement>('[data-agent-more]');
    expect(more()).not.toBeNull();
    act(() => more()!.click());
    expect(more()).toBeNull();
    unmount();
    mount(null);
    expect(more()).toBeNull();
  });

  it("keeps a project's Show archived open after coming back", () => {
    localStorage.setItem(AGENT_PANEL_VIEW_KEY, JSON.stringify({ ...DEFAULT_AGENT_PANEL_VIEW, groupBy: 'project' }));
    sessionsOf([agentSummary('live'), agentSummary('old', { archivedAt: 1 })]);
    mount(null);
    const toggle = () => host.querySelector<HTMLButtonElement>('[data-archived-toggle]')!;
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    act(() => toggle().click());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    unmount();
    mount(null);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
  });

  it("keeps a chat's sub-agent Show more open after coming back", () => {
    sessionsOf([agentSummary('p'), ...['k1', 'k2', 'k3', 'k4'].map((id) => agentSummary(id, { parentSessionId: 'p' }))]);
    mount(null);
    const toggle = () => host.querySelector<HTMLButtonElement>('[data-subagent-toggle]')!;
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    act(() => toggle().click());
    unmount();
    mount(null);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
  });

  it('lands the list where it was scrolled to', () => {
    mount(null);
    const list = () => host.querySelector<HTMLDivElement>('[data-agent-panel-list]')!;
    act(() => { list().scrollTop = 240; list().dispatchEvent(new Event('scroll')); });
    unmount();
    mount(null);
    expect(list().scrollTop).toBe(240);
  });
});
