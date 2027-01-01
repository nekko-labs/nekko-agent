// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { openWorkflowRun } from '../notifications';
import { useFlowScope } from '../components/flow/flowScope';
import { useStore } from '../store';
import { WorkflowsView } from './WorkflowsView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const run = (id: string, status: string, startedAt: number) => ({ id, workflowId: 'w', status, triggerKind: 'git', triggerLabel: `PR ${id}`, startedAt, steps: [] });
const workflow = { id: 'w', name: 'Review pull requests', enabled: true, category: 'Code', steps: [{ id: 's', kind: 'prompt', name: 'Review', run: 'Review it' }], triggers: [{ id: 't', kind: 'git' }], createdAt: 1, updatedAt: 1, runCount: 1 };
const cancelWorkflowRun = vi.fn(async () => {});
let push: (next: unknown) => void = () => {};
let runs: ReturnType<typeof run>[];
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
  }, {
    get(t: Record<string, unknown>, k: string) {
      if (k in t) return t[k];
      if (k.startsWith('on')) return () => () => {};
      if (k.startsWith('list')) return async () => [];
      return async () => null;
    },
  }) as never;
  useStore.setState({ settings: { providers: [], workspaces: [], mcpServers: [] }, workflowFocus: null } as never);
  useFlowScope.getState().fit();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root.render(<WorkflowsView />); });
  await act(async () => {});
  await act(async () => host.querySelector<HTMLElement>('[data-flow-item="here/w"]')!.click());
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.clearAllMocks(); });

const cancels = () => [...host.querySelectorAll<HTMLButtonElement>('[data-cancel-waiting]')];

describe('runs waiting their turn (#5946)', () => {
  it('lists every waiting run with Cancel, above the ten newest others', () => {
    expect(cancels()).toHaveLength(12);
    expect([...host.querySelectorAll('[data-run-id]')].map((b) => b.getAttribute('data-run-id'))).toEqual(
      [...runs.slice(0, 12), ...runs.slice(12, 22)].map((r) => r.id),
    );
  });

  it('cancels that run alone, keeps the focus on its row, and drops the button once it is over', async () => {
    const button = cancels()[3]!;
    expect(button.getAttribute('aria-label')).toBe('Cancel the waiting run: PR wait-9');
    await act(async () => { button.focus(); button.click(); });
    expect(cancelWorkflowRun.mock.calls).toEqual([['wait-9']]);
    expect(document.activeElement?.getAttribute('data-run-id')).toBe('wait-9');

    await act(async () => push({ workflows: [workflow], runs: runs.map((r) => (r.id === 'wait-9' ? { ...r, status: 'cancelled', endedAt: 1_001, message: 'Cancelled.' } : r)) }));
    expect(cancels()).toHaveLength(11);
  });

  it('opens the run a notification is about, also an old one, and goes back to the latest', async () => {
    await act(async () => openWorkflowRun({ workflowId: 'w', runId: 'old-11' }));
    expect(host.querySelector('[data-run-id="old-11"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('[data-flow-run="old-11"]')?.textContent).toContain('PR old-11');
    expect(useStore.getState().workflowFocus).toBeNull();
    // Its buttons still act on the run in progress, not on the old one.
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Stop')!.click());
    expect(cancelWorkflowRun.mock.calls).toEqual([['live']]);
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show the latest run')!.click());
    expect(host.querySelector('[data-flow-run]')).toBeNull();
  });

  it('shows neither when nothing waits', async () => {
    await act(async () => push({ workflows: [workflow], runs: runs.filter((r) => r.status !== 'queued') }));
    expect(cancels()).toHaveLength(0);
  });
});
