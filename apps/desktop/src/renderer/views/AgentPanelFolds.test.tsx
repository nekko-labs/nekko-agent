// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AppSettings, SessionSummary } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { PROJECT, agentSummary } from '../tests/renderSidebar.js';
import {
  AgentSidebar, COLLAPSED_CLUSTERS_KEY, COLLAPSED_GROUPS_KEY, EXPANDED_ARCHIVED_KEY, EXPANDED_GROUPS_KEY, HIDDEN_SUBAGENTS_KEY, SHOWN_SUBAGENTS_KEY, SHOW_ARCHIVED_KEY, resetAgentListScroll,
} from './WorkspacesView.js';
import { SUBAGENT_LIST_EXPANDED_KEY } from '../components/SubagentList.js';
import { AGENT_PANEL_VIEW_KEY, DEFAULT_AGENT_PANEL_VIEW } from './agentPanelView.js';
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
  selectChat(selectedId);
}
function selectChat(selectedId: string | null) {
  const noop = () => {};
  act(() => root!.render(<AgentSidebar onOpenChat={noop} onOpenTerminal={noop} onCreate={async () => {}} selectedId={selectedId} onClosePanel={noop} />));
}
function unmount() { act(() => root?.unmount()); root = null; }

const heading = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find((b) => b.textContent?.includes(name))!;

beforeEach(() => {
  for (const k of [AGENT_PANEL_VIEW_KEY, COLLAPSED_GROUPS_KEY, COLLAPSED_CLUSTERS_KEY, DEFINED_CHAT_GROUPS_KEY, SHOW_ARCHIVED_KEY, EXPANDED_GROUPS_KEY, EXPANDED_ARCHIVED_KEY, SUBAGENT_LIST_EXPANDED_KEY, HIDDEN_SUBAGENTS_KEY, SHOWN_SUBAGENTS_KEY]) localStorage.removeItem(k);
  resetAgentListScroll();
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
    act(() => root!.render(<AgentSidebar onOpenChat={() => {}} onOpenTerminal={() => {}} onCreate={async () => {}} selectedId="a" onClosePanel={() => {}} />));
    expect(heading('Nekko updates').getAttribute('aria-expanded')).toBe('true');
  });
});

describe('Done subagent trees', () => {
  const count = () => host.querySelector<HTMLButtonElement>('[data-subagent-fold]')!;
  const childRow = () => host.querySelector('[data-subagent-row="child"]');
  const setPair = (child: Partial<SessionSummary> = {}) => useStore.setState({
    sessions: [agentSummary('parent'), agentSummary('child', { parentSessionId: 'parent', ...child })],
  });

  it('shows just the count until the Done parent or its child is selected', () => {
    setPair();
    mount(null);
    expect(count().textContent).toContain('1 sub-agent');
    expect(count().getAttribute('aria-expanded')).toBe('false');
    expect(childRow()).toBeNull();
    selectChat('parent');
    expect(childRow()).not.toBeNull();
    selectChat('child');
    expect(childRow()).not.toBeNull();
    selectChat(null);
    expect(childRow()).toBeNull();
  });

  it('keeps a worker’s own delegates in the same Done tree, not beside it as chats', () => {
    useStore.setState({ sessions: [
      agentSummary('leaf', { parentSessionId: 'child', modelId: 'gpt-6.1-terra' }),
      agentSummary('child', { parentSessionId: 'parent', modelId: 'gpt-6.2-sol' }),
      agentSummary('parent'), agentSummary('independent', { modelId: 'gpt-6.1-terra' }),
    ] });
    mount(null);
    expect(count().textContent).toContain('2 sub-agents');
    expect(host.textContent).not.toContain('Chat leaf');
    expect(host.textContent).toContain('Chat independent');
    selectChat('leaf');
    expect(childRow()).not.toBeNull();
    expect(host.querySelector('[data-subagent-list] [data-subagent-list] [data-subagent-row="leaf"]')).not.toBeNull();
    expect(host.textContent?.match(/Chat leaf/g)).toHaveLength(1);
  });

  it('lifts queued work from a grandchild to the root card', () => {
    useStore.setState({ sessions: [agentSummary('parent'), agentSummary('child', { parentSessionId: 'parent' }),
      agentSummary('leaf', { parentSessionId: 'child', queue: ['Continue working'] })] });
    mount(null);
    expect(heading('Building')).toBeDefined();
    expect(heading('Done')).toBeUndefined();
    expect(host.querySelector('[data-subagent-row="leaf"]')).not.toBeNull();
  });

  it('keeps rows on a parent with a queued subagent', () => {
    setPair({ queue: ['Continue working'] });
    mount(null);
    expect(heading('Building')).toBeDefined();
    expect(childRow()).not.toBeNull();
  });

  it('remembers disclosure from the count across remounts', () => {
    setPair();
    mount(null);
    act(() => count().click());
    expect(childRow()).not.toBeNull();
    unmount();
    mount(null);
    expect(count().getAttribute('aria-expanded')).toBe('true');
    act(() => count().click());
    expect(childRow()).toBeNull();
    unmount();
    mount(null);
    expect(count().getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps a manual fold made before this preference existed', () => {
    setPair();
    localStorage.setItem(HIDDEN_SUBAGENTS_KEY, JSON.stringify(['parent']));
    mount('parent');
    expect(childRow()).toBeNull();
    act(() => count().click());
    expect(childRow()).not.toBeNull();
  });

  it('applies the Done default regardless of how the panel is grouped', () => {
    setPair();
    localStorage.setItem(AGENT_PANEL_VIEW_KEY, JSON.stringify({ groupBy: 'project' }));
    mount(null);
    expect(childRow()).toBeNull();
  });

  it('toggles and saves the default from the Agents panel Show menu', () => {
    setPair();
    mount(null);
    const click = (selector: string) => act(() => host.querySelector<HTMLButtonElement>(selector)!.click());
    click('[data-agent-view-button]');
    click('[data-view-menu-row="show"]');
    const choice = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')]
      .find((button) => button.textContent?.includes('Collapse Done subagents'))!;
    expect(choice.getAttribute('aria-checked')).toBe('true');
    act(() => choice.click());
    expect(choice.getAttribute('aria-checked')).toBe('false');
    expect(childRow()).not.toBeNull();
    unmount();
    mount(null);
    expect(childRow()).not.toBeNull();
    click('[data-agent-view-button]');
    const reset = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((button) => button.textContent?.includes('Reset to defaults'))!;
    act(() => reset.click());
    expect(childRow()).toBeNull();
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
    mount('p');
    const toggle = () => host.querySelector<HTMLButtonElement>('[data-subagent-toggle]')!;
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    act(() => toggle().click());
    unmount();
    mount('p');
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

describe('moving the sidebar selection', () => {
  it('reads geometry only in the next frame, cancels stale moves and cleans up an interrupted wash', () => {
    vi.useFakeTimers();
    try {
      mount('a');
      const list = host.querySelector<HTMLElement>('[data-agent-panel-list]')!;
      const wash = host.querySelector<HTMLElement>('.agent-selection-wash')!;
      const rect = vi.fn(() => new DOMRect(0, 0, 100, 40));
      list.getBoundingClientRect = rect;
      for (const row of host.querySelectorAll<HTMLElement>('.agent-chip-chat')) row.getBoundingClientRect = rect;
      const cancel = vi.fn();
      const animate = vi.fn(() => ({ cancel, onfinish: null }) as unknown as Animation);
      wash.animate = animate;
      selectChat('b');
      selectChat('c');
      expect(rect).not.toHaveBeenCalled();
      act(() => vi.advanceTimersToNextFrame());
      expect(animate).toHaveBeenCalledOnce();
      expect(wash.hidden).toBe(false);
      expect(host.querySelectorAll('[data-sliding]')).toHaveLength(1);
      selectChat('a');
      expect(cancel).toHaveBeenCalledOnce();
      expect(wash.hidden).toBe(true);
      expect(host.querySelector('[data-sliding]')).toBeNull();
      unmount();
      act(() => vi.advanceTimersToNextFrame());
      expect(animate).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
});
