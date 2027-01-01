// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { WorkflowRun } from '@nekko-agent/shared';
import { useStore } from '../store';
import { WorkflowsView } from './WorkflowsView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RAW = 'hypergate: not permitted: gmail-app-password';
const need = { kind: 'hypergate' as const, id: 'gmail', label: 'Gmail', stepIds: ['send'] };
const workflow = {
  id: 'w', name: 'Monthly invoice', enabled: true, category: 'Code',
  steps: [{ id: 'check', kind: 'shell', name: 'Check what is due', run: 'python3 due.py' }, { id: 'send', kind: 'shell', name: 'Send it', run: 'python3 send.py' }],
  triggers: [{ id: 't', kind: 'schedule', cron: '0 9 * * *' }], createdAt: 1, updatedAt: 1, runCount: 1, lastStatus: 'failure',
};
const failed: WorkflowRun = {
  id: 'r', workflowId: 'w', status: 'failure', triggerKind: 'schedule', triggerLabel: 'Daily', startedAt: 1, endedAt: 2, message: RAW,
  steps: [{ stepId: 'check', status: 'success', attempt: 1, startedAt: 1 }, { stepId: 'send', status: 'failure', attempt: 1, startedAt: 1, error: RAW }],
};
const checkWorkflowSetup = vi.fn(async () => []);
const openHypergatePane = vi.fn();
let root: Root;
let host: HTMLElement;

async function show(wf: object, runs: WorkflowRun[]) {
  window.nekko = new Proxy({ listWorkflows: async () => ({ workflows: [wf], runs }), checkWorkflowSetup }, {
    get(t: Record<string, unknown>, k: string) {
      if (k in t) return t[k];
      if (k.startsWith('on')) return () => () => {};
      if (k.startsWith('list')) return async () => [];
      return async () => null;
    },
  }) as never;
  await act(async () => { root.render(<WorkflowsView />); });
  await act(async () => {});
  await act(async () => [...host.querySelectorAll<HTMLElement>('[role=tab]')].find((b) => b.textContent === 'List')!.click());
}
const row = () => host.querySelector('[data-workflow-row="w"]')!;
const press = (label: string) => act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === label)!.click());

beforeEach(() => {
  window.matchMedia ??= ((media: string) => ({ matches: false, media, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never;
  Object.assign(SVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });
  Element.prototype.scrollIntoView = () => {};
  useStore.setState({ settings: { providers: [], workspaces: [], mcpServers: [] }, workflowFocus: null, openHypergatePane } as never);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.clearAllMocks(); });

describe('a run that waits for a yes (#5806)', () => {
  const approval = { stepId: 'send', text: 'Dear Sam', files: [{ name: 'a.pdf', path: '/f/a.pdf', size: 3, sha256: 's' }], hash: 'h1', askedAt: 1, expiresAt: 9e12, editable: true };
  const waiting = { ...failed, status: 'waiting', endedAt: undefined, message: undefined, steps: [], approval } as unknown as WorkflowRun;

  it('shows all of it, and answers for exactly that question', async () => {
    await show(workflow, [waiting]);
    const answerWorkflowRun = vi.fn(async () => ({ ok: true }));
    (window.nekko as unknown as Record<string, unknown>).answerWorkflowRun = answerWorkflowRun;
    await press('Answer');
    const box = host.querySelector<HTMLTextAreaElement>('[data-run-approval] textarea')!;
    expect(box.value).toBe('Dear Sam');
    expect(host.querySelector('[data-run-approval]')?.textContent).toContain('a.pdf');
    await press('Yes, go on');
    expect(answerWorkflowRun).toHaveBeenLastCalledWith({ runId: 'r', hash: 'h1', yes: true });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Dear Samantha');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press('Yes, go on');
    expect(answerWorkflowRun).toHaveBeenLastCalledWith({ runId: 'r', hash: 'h1', yes: true, text: 'Dear Samantha' });
    await press('Not now');
    expect(answerWorkflowRun).toHaveBeenLastCalledWith({ runId: 'r', hash: 'h1', yes: false });
  });
});

describe('an automation that is not set up, or stopped (#5816)', () => {
  it('offers the connection in place of a failure', async () => {
    await show({ ...workflow, needs: [need] }, [failed]);
    expect(row().textContent).toContain('Needs Gmail');
    expect(row().textContent).not.toContain('stopped');
    await press('Finish setup');
    expect(checkWorkflowSetup).toHaveBeenCalledWith('w');
    expect(host.querySelector('[data-automation-setup]')?.textContent).toContain('For: Send it');
    expect(host.querySelector('[data-run-problem]')).toBeNull();
    expect(host.querySelectorAll('[data-needs]')).toHaveLength(1);
    expect(host.textContent).not.toContain(RAW);
    await press('Connect Gmail');
    expect(openHypergatePane).toHaveBeenCalledWith('#connect/gmail');
  });

  it('says once where it stopped, with the raw text only under Technical details', async () => {
    await show(workflow, [failed]);
    await act(async () => (row().querySelector('button[aria-expanded]') as HTMLButtonElement).click());
    expect(host.querySelector('[data-run-problem="stopped"]')?.textContent).toContain('It stopped at "Send it"');
    expect(host.textContent!.split(RAW)).toHaveLength(2);
    expect(host.querySelector('details pre')?.textContent).toBe(RAW);
    expect(host.textContent).not.toContain('python3');
    expect(host.textContent).toContain('Every day at');
  });

  it('asks for a new sign-in without calling it a failure', async () => {
    await show(workflow, [{ ...failed, reason: { kind: 'signIn', need }, message: 'signed out' }]);
    expect(row().textContent).toContain('needs you');
    await act(async () => (row().querySelector('button[aria-expanded]') as HTMLButtonElement).click());
    expect(host.querySelector('[data-run-problem="signIn"]')?.textContent).toContain('Gmail needs you to sign in again');
    await press('Sign in to Gmail');
    expect(openHypergatePane).toHaveBeenCalled();
  });

  it('says that it paused itself, why, and turns back on with one press', async () => {
    const paused = { ...workflow, enabled: false, autoPaused: { at: Date.now() - 60_000, failures: 3, since: 1, runId: 'r' } };
    await show(paused, [failed]);
    expect(row().textContent).toContain('3 failed runs in a row');
    expect(row().textContent).toContain('paused');
    const updateWorkflow = vi.fn(async () => ({ ...paused, enabled: true }));
    (window.nekko as unknown as Record<string, unknown>).updateWorkflow = updateWorkflow;
    await act(async () => host.querySelector<HTMLButtonElement>('[data-row-turn-on]')!.click());
    expect(updateWorkflow).toHaveBeenCalledWith('w', { enabled: true });
    await act(async () => (row().querySelector('button[aria-expanded]') as HTMLButtonElement).click());
    expect(host.querySelector('[data-auto-paused]')?.textContent).toContain('It paused itself after 3 failed runs in a row');
    expect(row().textContent).toContain('Run');
  });

  it('one a person turned off does not say it paused itself', async () => {
    await show({ ...workflow, enabled: false }, [failed]);
    expect(host.querySelector('[data-row-turn-on]')).toBeNull();
    expect(row().textContent).not.toContain('in a row');
  });
});
