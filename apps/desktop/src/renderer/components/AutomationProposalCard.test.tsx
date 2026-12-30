// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AutomationProposal, NewWorkflow, ProviderConfig, ToolResult, Workflow } from '@nekko-agent/shared';

vi.mock('./WorkflowEditor.js', () => ({
  WorkflowModelField: ({ onChange, modelId }: { modelId?: string; onChange: (p: string, m: string) => void }) => (
    <button type="button" data-pick onClick={() => onChange('local', 'small')}>{modelId ?? 'none'}</button>
  ),
}));

import { useStore } from '../store.js';
import { AutomationProposalCard, AutomationProposals, type AutomationProposalsValue } from './AutomationProposalCard.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const draft: NewWorkflow = {
  name: 'Morning mail', triggers: [{ id: 't1', kind: 'schedule', cron: '0 8 * * 1-5' }], toolAccess: 'allowlist', notify: 'always',
  steps: [{ id: 'read', name: 'Read', kind: 'prompt', run: 'Say who is waiting.', allowedTools: ['Read', 'Grep', 'Glob', 'WebFetch', 'Bash(gh *)', 'Bash(git *)'] }],
  providerId: 'cloud', modelId: 'big', chat: {},
};
const change: AutomationProposal = {
  kind: 'change', at: 1, workflowId: 'w1', name: 'Morning mail', updatedAt: 5,
  patch: { triggers: [{ id: 't2', kind: 'schedule', cron: '30 9 * * *' }] },
};
const live = { id: 'w1', name: 'Morning mail', updatedAt: 5, steps: [], triggers: [{ id: 'hook', kind: 'webhook', webhookSecret: 'k' }, { id: 't1', kind: 'schedule', cron: '0 8 * * *' }] } as unknown as Workflow;
const provider = (id: string, over: Partial<ProviderConfig> = {}) => ({ id, kind: 'openai-compat', label: id, baseUrl: '', enabled: true, ...over }) as ProviderConfig;
const resultOf = (automation: AutomationProposal, id = 'c1'): ToolResult => ({ toolCallId: id, output: 'drafted', automation });

describe('the card of a drafted automation (#5804)', () => {
  let root: Root | undefined;
  let host: HTMLElement;
  let workflows: Workflow[];
  let push: (s: { workflows: Workflow[]; runs: never[] }) => void = () => {};
  const api = {
    createWorkflow: vi.fn(async (w: NewWorkflow) => ({ ...w, id: 'made' })),
    updateWorkflow: vi.fn(async (id: string, p: object) => ({ id, ...p })),
    listWorkflows: vi.fn(async () => ({ workflows, runs: [] })),
    onWorkflowsUpdated: vi.fn((cb: typeof push) => { push = cb; return () => {}; }),
    getClaudeCapability: vi.fn(async (id: string) => (id === 'plan' ? { claude: true, state: 'disabled', message: 'A Claude plan needs a person there.' } : { claude: false, state: 'enabled' })),
    acpApps: vi.fn(async () => [{ id: 'agy', unattended: false }]),
  };
  const answer = vi.fn(async () => {});
  beforeEach(() => {
    vi.clearAllMocks();
    workflows = [];
    (window as unknown as { nekko: unknown }).nekko = api;
    useStore.setState({ providers: [provider('cloud'), provider('local'), provider('plan'), provider('app', { kind: 'acp-agent', acpAgent: { appId: 'agy' } })] });
    host = document.createElement('div');
    document.body.append(host);
  });
  afterEach(() => { act(() => root?.unmount()); root = undefined; host.remove(); });

  const show = async (proposal: AutomationProposal, chat: Partial<AutomationProposalsValue> = {}) => {
    root ??= createRoot(host);
    const result = resultOf(proposal);
    await act(async () => root!.render(
      <AutomationProposals.Provider value={{ messages: [{ toolResult: result }], answer, ...chat }}><AutomationProposalCard result={result} /></AutomationProposals.Provider>,
    ));
  };
  const yes = () => host.querySelector<HTMLButtonElement>('[data-proposal-yes]')!;
  const click = async (el: HTMLElement) => { await act(async () => el.click()); };

  it('says what it does, when and what it may do, and saves nothing by itself', async () => {
    await show({ kind: 'new', at: 1, draft });
    expect(host.textContent).toContain('Morning mail');
    expect(host.querySelector('[data-proposal-field="when"]')!.textContent).toMatch(/Monday to Friday at .*8/);
    expect(host.textContent).toContain('Say who is waiting.');
    expect(host.querySelector('[data-proposal-field="may"]')!.textContent).toContain('It changes nothing.');
    expect(api.createWorkflow).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
  });

  it('Turn on saves it once, on, with its model, and notes the answer', async () => {
    await show({ kind: 'new', at: 1, draft });
    await click(yes());
    expect(api.createWorkflow).toHaveBeenCalledTimes(1);
    expect(api.createWorkflow).toHaveBeenCalledWith({ ...draft, enabled: true });
    expect(answer).toHaveBeenCalledWith('c1', { did: 'on', workflowId: 'made' });
  });

  it('a second press after the note failed makes no second automation', async () => {
    answer.mockRejectedValueOnce(new Error('offline'));
    await show({ kind: 'new', at: 1, draft });
    await click(yes());
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('offline');
    workflows = [{ ...draft, id: 'made' } as unknown as Workflow];
    await click(yes());
    expect(api.createWorkflow).toHaveBeenCalledTimes(1);
    expect(answer).toHaveBeenLastCalledWith('c1', { did: 'on', workflowId: 'made' });
  });

  it('Not now saves nothing, and the draft can be shown again', async () => {
    await show({ kind: 'new', at: 1, draft });
    await click(host.querySelector<HTMLElement>('[data-proposal-no]')!);
    expect(api.createWorkflow).not.toHaveBeenCalled();
    expect(answer).toHaveBeenCalledWith('c1', { did: 'dismissed' });
    await show({ kind: 'new', at: 1, draft }, { answers: { c1: { did: 'dismissed' } } });
    expect(yes()).toBeNull();
    await click(host.querySelector('button')!);
    expect(yes().disabled).toBe(false);
  });

  it.each([['plan', 'A Claude plan needs a person there.'], ['app', 'does not run on its own']])('a model that may not run alone (%s) cannot be turned on until another is picked', async (providerId, why) => {
    await show({ kind: 'new', at: 1, draft: { ...draft, providerId, modelId: 'm' } });
    expect(yes().disabled).toBe(true);
    expect(host.querySelector('[data-proposal-why]')!.textContent).toContain(why);
    await click(host.querySelector<HTMLElement>('[data-pick]')!);
    expect(yes().disabled).toBe(false);
    await click(yes());
    expect(api.createWorkflow).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'local', modelId: 'small' }));
  });

  it('a draft with no model says why and waits for one', async () => {
    const { providerId: _p, modelId: _m, ...bare } = draft;
    await show({ kind: 'new', at: 1, draft: bare, refused: 'A Claude plan needs a person there.' });
    expect(yes().disabled).toBe(true);
    expect(host.querySelector('[data-proposal-why]')!.textContent).toContain('A Claude plan needs a person there. Pick another model.');
  });

  it('a draft whose provider was removed since waits for another', async () => {
    await show({ kind: 'new', at: 1, draft: { ...draft, providerId: 'gone' } });
    expect(yes().disabled).toBe(true);
  });

  it('a one-time run whose time has gone cannot be turned on', async () => {
    await show({ kind: 'new', at: 1, draft: { ...draft, triggers: [{ id: 'o', kind: 'schedule', runAt: 1000 }] } });
    expect(yes().disabled).toBe(true);
  });

  it('Keep changes only what it says and leaves other starts alone', async () => {
    workflows = [live];
    await show(change);
    expect(host.querySelector('[data-proposal-field="when"]')!.textContent).toMatch(/Before: Every day at .*8.*Every day at .*9/);
    expect(host.querySelector('[data-proposal-field="does"]')).toBeNull();
    await click(yes());
    expect(api.updateWorkflow).toHaveBeenCalledWith('w1', { triggers: [live.triggers[0], { id: 't2', kind: 'schedule', cron: '30 9 * * *' }] });
    expect(answer).toHaveBeenCalledWith('c1', { did: 'kept', workflowId: 'w1' });
  });

  it('refuses a change to an automation that changed since, or is gone', async () => {
    workflows = [live];
    await show(change);
    // Changed behind the card's back: the press looks again before it saves.
    workflows = [{ ...live, updatedAt: 6 }];
    await click(yes());
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('changed after this was proposed');
    await act(async () => push({ workflows, runs: [] }));
    expect(yes().disabled).toBe(true);
    expect(host.querySelector('[data-proposal-why]')!.textContent).toContain('changed after this was proposed');
    expect(host.textContent).not.toContain('Before:');
    await act(async () => push({ workflows: [], runs: [] }));
    expect(yes().disabled).toBe(true);
    expect(host.querySelector('[data-proposal-why]')!.textContent).toContain('no longer exists');
    expect(api.updateWorkflow).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
  });

  const step = (id: string, run: string, more = {}) => ({ id, name: id, kind: 'prompt' as const, run, ...more });
  const changing = (patch: Extract<AutomationProposal, { kind: 'change' }>['patch']): AutomationProposal => ({ kind: 'change', at: 1, workflowId: 'w1', name: 'x', updatedAt: 5, patch });
  const states = () => [...host.querySelectorAll('[data-proposal-step]')].map((e) => e.getAttribute('data-proposal-step'));
  const notes = () => [...host.querySelectorAll('[data-proposal-note]')].map((e) => e.textContent);

  it('shows the access a change gives, and new, changed and removed steps', async () => {
    workflows = [{ ...live, toolAccess: 'allowlist', steps: [step('a', 'old', { allowedTools: ['Read'] }), step('b', 'gone')] }];
    await show(changing({ toolAccess: 'workspace', steps: [{ keep: 'a', set: { run: 'fresh' }, unset: ['allowedTools'] }, { add: step('c', 'more') }] }));
    expect(host.querySelector('[data-proposal-field="may"]')!.textContent).toMatch(/Before: Only the tools its steps list: Read.*Read and change files/);
    expect(states()).toEqual(['changed', 'new', 'removed']);
    expect(host.textContent).toContain('Before: old');
  });

  // The card is what the person says yes to, so no saved field may differ from what it shows.
  it.each<[string, object, Record<string, unknown>, string[], RegExp]>([
    ['retries', { retries: 3 }, { retries: 1 }, [], /Before: Tries again after a failure: 3.*Tries again after a failure: 1/],
    ['a first retry', {}, { retries: 1 }, [], /Before: Tries again after a failure: 0.*: 1/],
    ['going on after a failure', {}, { continueOnError: true }, [], /Before: If it fails, stop.*go on anyway/],
    ['a way back that is gone', { onFailure: { goto: 'step', stepId: 'b' } }, {}, ['onFailure'], /Before: If it fails, back to b.*If it fails, stop/],
    ['a next step that is gone', { onSuccess: { goto: 'step', stepId: 'b' } }, {}, ['onSuccess'], /Before: After it: b.*After it: the next step/],
    ['the tools of one step', { allowedTools: ['Edit'] }, { allowedTools: ['Read'] }, [], /Before: May use: Edit.*May use: Read/],
    ['a field with no words of its own', { timeoutSec: 5 }, { timeoutSec: 9 }, [], /Before: timeoutSec: 5.*timeoutSec: 9/],
  ])('shows a change to %s', async (_name, had, set, unset, says) => {
    workflows = [{ ...live, toolAccess: 'allowlist', steps: [step('a', 'same', had), step('b', 'other')] }];
    await show(changing({ steps: [{ keep: 'a', set, unset }, { keep: 'b' }] }));
    expect(states()).toEqual(['changed', 'same']);
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toMatch(says);
  });

  it('says that a step is a command, and shows a new order', async () => {
    workflows = [{ ...live, toolAccess: 'allowlist', steps: [step('a', 'npm test', { kind: 'shell' }), step('b', 'Say it.')] }];
    await show(changing({ steps: [{ keep: 'b' }, { keep: 'a', set: { run: 'npm run all' } }] }));
    expect(host.querySelector('[data-proposal-kind="shell"]')!.textContent).toBe('Command');
    expect(host.textContent).toContain('Before: npm test');
    expect(host.querySelector('[data-proposal-order]')!.textContent).toBe('Order before: a, b');
  });

  it('Keep leaves every value the change does not name as it is saved', async () => {
    const hook = { id: 'hook', name: 'Tell', kind: 'action' as const, run: 'webhook.post', params: { url: 'https://hooks.example.com/made-up/abc' } };
    const shell = { id: 'run', name: 'Run', kind: 'shell' as const, run: 'deploy --token made-up-value-1', cwd: 'apps', retries: 2 };
    workflows = [{ ...live, steps: [hook, shell] }];
    await show(changing({ steps: [{ keep: 'hook' }, { keep: 'run', set: { retries: 1 } }, { add: step('c', 'more') }] }));
    await click(yes());
    expect(api.updateWorkflow).toHaveBeenCalledWith('w1', { steps: [hook, { ...shell, retries: 1 }, step('c', 'more')] });
  });

  it('once kept, it still says what changed', async () => {
    workflows = [{ ...live, updatedAt: 9, steps: [step('a', 'fresh')] }];
    await show(changing({ notify: 'always', steps: [{ keep: 'a', set: { run: 'fresh' } }] }), { answers: { c1: { did: 'kept', workflowId: 'w1' } } });
    expect(states()).toEqual(['changed']);
    expect(host.textContent).toContain('fresh');
    expect(host.textContent).toContain('After every run');
    expect(host.textContent).not.toContain('Before:');
    expect(host.textContent).toContain('You kept this change.');
  });

  it('says it when a change stops asking for a yes, and that a kept fix leaves it paused', async () => {
    const ask = { id: 'ask', name: 'Ask me', kind: 'approve' as const, run: 'Send it?' };
    workflows = [{ ...live, steps: [step('a', 'one'), ask] }];
    const fewer = changing({ steps: [{ keep: 'a' }] });
    await show(fewer);
    expect(host.querySelector('[data-proposal-field="yes"]')!.textContent).toContain('no longer wait for your yes at "Ask me"');
    workflows = [{ ...live, updatedAt: 9, enabled: false, autoPaused: { at: 1, failures: 3, since: 1, runId: 'r' } }];
    await act(async () => push({ workflows, runs: [] }));
    await show(fewer, { answers: { c1: { did: 'kept', workflowId: 'w1' } } });
    expect(host.textContent).toContain('The automation is still paused.');
  });

  it('has no buttons once answered, replaced by a later draft, or where the person cannot act', async () => {
    const mine = resultOf({ kind: 'new', at: 1, draft });
    await show({ kind: 'new', at: 1, draft }, { messages: [{ toolResult: mine }, { toolResult: resultOf({ kind: 'new', at: 2, draft }, 'c2') }] });
    expect(host.querySelector('[data-automation-proposal="replaced"]')).not.toBeNull();
    expect(yes()).toBeNull();
    await show({ kind: 'new', at: 1, draft }, { answer: undefined });
    expect(yes()).toBeNull();
    await show({ kind: 'new', at: 1, draft }, { answers: { c1: { did: 'on', workflowId: 'made' } } });
    expect(yes()).toBeNull();
    expect(host.textContent).toContain('You turned this on.');
  });

  it('says where it waits for a yes, what it shows there, and where a no goes', async () => {
    const write = { id: 'write', name: 'Write email', kind: 'prompt' as const, run: 'Write it.' };
    const ask = { id: 'ask', name: 'Ask me', kind: 'approve' as const, run: 'Send this?\n\n{{steps.write.output}}' };
    const send = { id: 'send', name: 'Send', kind: 'prompt' as const, run: 'Send it.' };
    await show({ kind: 'new', at: 1, draft: { ...draft, toolAccess: 'workspace', steps: [write, ask, send] } });
    expect(host.querySelector('[data-proposal-kind="approve"]')?.textContent).toBe('Waits for your yes');
    expect(host.textContent).toContain('Send this?\n\n[Shows what "Write email" made]');
    expect(host.textContent).toContain('If you say no, it stops there');
    expect(host.textContent).not.toContain('{{');

    workflows = [{ ...live, steps: [write, ask, send] } as unknown as Workflow];
    act(() => root?.unmount());
    root = undefined;
    await show({ kind: 'change', at: 1, workflowId: 'w1', name: 'Morning mail', updatedAt: 5, patch: { steps: [{ keep: 'write' }, { keep: 'send' }] } });
    const gone = host.querySelector('[data-proposal-step="removed"]');
    expect(gone?.textContent).toContain('It will no longer wait for your yes here.');
  });
});
