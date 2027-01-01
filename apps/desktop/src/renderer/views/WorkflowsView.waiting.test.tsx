// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AUTOMATIONS_LINK } from '../../notificationPolicy';
import { DeepLinkListener } from '../components/DeepLink';
import { openWorkflowRun, startDesktopNotifications } from '../notifications';
import { useStore } from '../store';
import { WorkflowsView } from './WorkflowsView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const run = (id: string, status: string, startedAt: number) => ({ id, workflowId: 'w', status, triggerKind: 'git', triggerLabel: `PR ${id}`, startedAt, steps: [] });
const workflow = { id: 'w', name: 'Review pull requests', enabled: true, category: 'Code', steps: [{ id: 's', kind: 'prompt', name: 'Review', run: 'Review it' }], triggers: [{ id: 't', kind: 'git' }], createdAt: 1, updatedAt: 1, runCount: 1 };
const cancelWorkflowRun = vi.fn(async () => {});
let push: (next: unknown) => void = () => {};
let runs: ReturnType<typeof run>[];
let deepLink: (url: string) => void;
let agentEvent: (event: unknown) => void;
const initial = useStore.getState();
let root: Root;
let host: HTMLElement;

beforeEach(async () => {
  window.matchMedia ??= ((media: string) => ({ matches: false, media, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never;
  Object.assign(SVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });
  Element.prototype.scrollIntoView = () => {};
  // Newest first, as the daemon sends them: 12 wait, one runs, 12 are over.
  runs = [
    ...Array.from({ length: 12 }, (_, i) => run(`wait-${12 - i}`, 'queued', 1_000 - i)),
    run('live', 'running', 900),
    ...Array.from({ length: 12 }, (_, i) => run(`old-${i}`, 'success', 800 - i)),
  ];
  window.nekko = new Proxy({
    listWorkflows: async () => ({ workflows: [workflow], runs }),
    onWorkflowsUpdated: (cb: typeof push) => { push = cb; return () => {}; },
    cancelWorkflowRun,
    onDeepLink: (cb: typeof deepLink) => { deepLink = cb; return () => {}; },
    onAgentEvent: (cb: typeof agentEvent) => { agentEvent = cb; return () => {}; },
    pendingInput: async () => ({ bot: { sessionId: 'bot', apiCreated: true, approval: {
      call: { id: 'c', name: 'bash', input: {} }, reason: 'Awaiting permission', severity: 'low', requestedAt: 1,
    } } }),
  }, {
    get(t: Record<string, unknown>, k: string) {
      if (k in t) return t[k];
      if (k.startsWith('on')) return () => () => {};
      if (k.startsWith('list')) return async () => [];
      return async () => null;
    },
  }) as never;
  useStore.setState({ view: 'workflows', settings: { providers: [], workspaces: [], mcpServers: [] }, workflowFocus: null } as never);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root.render(<><WorkflowsView /><DeepLinkListener /></>); });
  await act(async () => {});
  await act(async () => [...host.querySelectorAll<HTMLElement>('[role=tab]')].find((b) => b.textContent === 'List')!.click());
  await act(async () => host.querySelector<HTMLElement>('[data-workflow-row="w"] button[aria-expanded]')!.click());
});
afterEach(() => { act(() => root.unmount()); host.remove(); useStore.setState(initial, true); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); });

const cancels = () => [...host.querySelectorAll<HTMLButtonElement>('[data-cancel-waiting]')];

describe('runs waiting their turn (#5946)', () => {
  it('lists every waiting run with Cancel, above the ten newest others, and counts them on the row', () => {
    expect(cancels()).toHaveLength(12);
    expect([...host.querySelectorAll('[data-run-id]')].map((b) => b.getAttribute('data-run-id'))).toEqual(
      [...runs.slice(0, 12), ...runs.slice(12, 22)].map((r) => r.id),
    );
    expect(host.querySelector('[data-runs-waiting]')?.textContent).toContain('12 waiting');
  });

  it('cancels that run alone, keeps the focus on its row, and drops the button once it is over', async () => {
    const button = cancels()[3]!;
    expect(button.getAttribute('aria-label')).toBe('Cancel the waiting run: PR wait-9');
    await act(async () => { button.focus(); button.click(); });
    expect(cancelWorkflowRun.mock.calls).toEqual([['wait-9']]);
    expect(document.activeElement?.getAttribute('data-run-id')).toBe('wait-9');

    await act(async () => push({ workflows: [workflow], runs: runs.map((r) => (r.id === 'wait-9' ? { ...r, status: 'cancelled', endedAt: 1_001, message: 'Cancelled.' } : r)) }));
    expect(cancels()).toHaveLength(11);
    expect(host.querySelector('[data-runs-waiting]')?.textContent).toContain('11 waiting');
  });

  it('opens the run a notification is about, from the map too', async () => {
    await act(async () => [...host.querySelectorAll<HTMLElement>('[role=tab]')].find((b) => b.textContent === 'Map')!.click());
    expect(host.querySelector('[data-run-id]')).toBeNull();
    await act(async () => openWorkflowRun({ workflowId: 'w', runId: 'old-3' }));
    expect(host.querySelector('[data-run-id="old-3"]')?.className).toContain(' bg-(--surface)');
    expect(useStore.getState().workflowFocus).toBeNull();
  });

  it.each(['native link', 'browser notification'] as const)('reveals the prompts from another section via %s', async (clickPath) => {
    const from = clickPath === 'native link' ? 'System automations' : 'CI runners';
    if (clickPath === 'native link') {
      await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[data-workflows-subnav] button')].find((b) => b.textContent?.trim() === from)!.click());
    } else {
      await act(async () => useStore.setState({ ciRunnersFocus: true }));
    }
    expect(host.querySelector('[data-workflows-subnav] [aria-current=page]')?.textContent?.trim()).toBe(from);
    expect(host.querySelector('[data-program-questions]')).toBeNull();

    if (clickPath === 'native link') {
      await act(async () => deepLink(AUTOMATIONS_LINK));
    } else {
      let notice: TestNotification | undefined;
      class TestNotification {
        static permission = 'granted';
        onclick?: () => void;
        constructor() { notice = this; }
        close() {}
      }
      vi.stubGlobal('Notification', TestNotification);
      vi.spyOn(window, 'focus').mockImplementation(() => {});
      const stop = startDesktopNotifications();
      try {
        agentEvent({ type: 'tool_approval_required', sessionId: 'bot', apiCreated: true, call: { id: 'c', name: 'bash', input: {} }, reason: 'Awaiting permission', severity: 'low' });
        await act(async () => notice!.onclick!());
      } finally { stop(); }
    }
    expect(host.querySelector('[data-workflows-subnav] [aria-current=page]')?.textContent?.trim()).toBe('Scheduled tasks');
    expect(host.querySelector('[data-program-question=bot]')?.textContent).toContain('Awaiting permission');
    expect(useStore.getState().programQuestionsFocus).toBe(false);
  });

  it('shows neither when nothing waits', async () => {
    await act(async () => push({ workflows: [workflow], runs: runs.filter((r) => r.status !== 'queued') }));
    expect(cancels()).toHaveLength(0);
    expect(host.querySelector('[data-runs-waiting]')).toBeNull();
  });
});
