// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Workflow } from '@nekko-agent/shared';

vi.mock('../WorkflowEditor.js', () => ({ WorkflowModelField: () => null }));

import { useStore } from '../../store.js';
import { FlowPage } from './FlowPage.js';
import { useFlowScope } from './flowScope.js';
import { forgetChats } from './kittChat.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const wf = (id: string, name: string, over: object = {}) => ({
  id, name, category: 'Work', enabled: true, createdAt: 1, updatedAt: 5, lastStatus: 'success', triggers: [{ id: `${id}-t`, kind: 'schedule', cron: '0 9 * * *' }],
  steps: [{ id: 'a', name: 'Read it', kind: 'prompt', run: 'Read the mail.' }, { id: 'b', name: 'Write it', kind: 'action', run: 'gmail.createDraft' }], ...over,
}) as unknown as Workflow;
const patch = { triggers: [{ id: 'n', kind: 'schedule', cron: '0 10 * * 1-5' }], steps: [{ keep: 'a' }, { keep: 'b' }, { add: { id: 'c', name: 'Tell Slack', kind: 'action', run: 'slack.postMessage' } }] };

// jsdom draws no SVG motion.
Object.assign(SVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });

describe('the flow map page', () => {
  let root: Root, host: HTMLElement, workflows: Workflow[];
  let agent: (e: object) => void = () => {};
  const api = {
    listWorkflows: vi.fn(async () => ({ workflows, runs: [] })), onWorkflowsUpdated: vi.fn(() => () => {}), listTasks: vi.fn(async () => []), onTasksUpdated: vi.fn(() => () => {}),
    listRunners: vi.fn(async () => { throw new Error('no runner here'); }), onRunnersChanged: vi.fn(() => () => {}), computerRead: vi.fn(async (_id: string, channel: string) => (channel === 'workflows:list' ? [{ id: 'x', name: 'Far away', enabled: true, shape: ['start:schedule', 'action:gmail'] }] : [])),
    createSession: vi.fn(async () => ({ id: 'chat' })), setSessionOptions: vi.fn(async () => ({})), getSession: vi.fn(async () => ({ automationAnswers: { old: { did: 'kept' } } })), sendChat: vi.fn(async () => {}),
    onAgentEvent: vi.fn((cb: typeof agent) => { agent = cb; return () => { agent = () => {}; }; }), updateWorkflow: vi.fn(async (id: string, p: object) => { workflows = workflows.map((w) => (w.id === id ? { ...w, ...p, updatedAt: 6 } : w)); return workflows.find((w) => w.id === id); }),
    listSessionSummaries: vi.fn(async () => []), runWorkflow: vi.fn(async () => ({ status: 'running' })),
  };
  const q = (s: string) => host.querySelector<HTMLElement>(s), all = (s: string) => [...host.querySelectorAll<HTMLElement>(s)];
  const click = (s: string) => act(async () => { const e = q(s); if (!e) throw new Error(`missing ${s}`); e.click(); });
  const type = async (text: string) => {
    const input = q('[data-flow-ask] input') as HTMLInputElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { q('[data-flow-ask]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  };
  const draft = async () => {
    await click('[data-flow-item="here/one"]');
    await type('Weekdays at 10, and tell Slack');
    await act(async () => agent({ type: 'tool_result', sessionId: 'chat', result: { toolCallId: 'c1', output: '', automation: { kind: 'change', at: 1, workflowId: 'one', name: 'One', updatedAt: 5, patch } } }));
    await act(async () => { agent({ type: 'text', sessionId: 'chat', delta: 'It starts at 10.' }); agent({ type: 'done', sessionId: 'chat', messageId: 'm' }); });
  };
  beforeEach(async () => {
    vi.clearAllMocks();
    forgetChats();
    workflows = [wf('one', 'One'), wf('two', 'Two', { steps: [{ id: 'z', name: 'Look', kind: 'shell', run: 'ls' }], lastStatus: 'failure' })];
    (window as unknown as { nekko: unknown }).nekko = api;
    useStore.setState({ providers: [{ id: 'p', kind: 'openai-compat', label: 'P', baseUrl: '', enabled: true, auth: 'none' }] as never, activeProviderId: 'p', activeModelId: 'm', sessions: [], hasFleet: false, computers: [{ id: 'far', name: 'Tower', state: 'online', change: true, read: true }] as never });
    useFlowScope.getState().fit();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<FlowPage page="automations" onEdit={() => {}} onRunners={() => {}} />));
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

  it('draws both computers\' automations, and an app they share once', () => {
    expect(all('[data-flow-item]').map((e) => e.dataset.flowItem)).toEqual(['here/one', 'here/two', 'far/x']);
    expect(all('[data-flow-app="gmail"]')).toHaveLength(1);
    expect(all('[data-wire^="use:"]')).toHaveLength(2);
  });
  it('tapping tags the message box and lights the matches; again takes it away', async () => {
    await click('[data-flow-app="gmail"]');
    expect(q('[data-flow-tag="app"]')?.textContent).toContain('Gmail');
    expect(q('[data-flow-item="here/two"]')?.hasAttribute('data-dim')).toBe(true);
    expect(q('[data-flow-item="far/x"]')?.hasAttribute('data-dim')).toBe(false);
    await click('[data-flow-app="gmail"]');
    expect(q('[data-flow-tag]')).toBeNull();
  });
  it('words that only name things move the map without a model', async () => {
    await type('what uses Gmail?');
    expect(useFlowScope.getState().tags).toEqual({ app: 'gmail' });
    expect(q('[data-flow-say]')?.textContent).toContain('2 matches.');
    expect(api.sendChat).not.toHaveBeenCalled();
  });
  it('another computer\'s steps are named by kind and cannot be opened or changed', async () => {
    await click('[data-flow-item="far/x"]');
    expect(all('[data-flow-stop]').map((e) => e.tagName)).toEqual(['DIV', 'DIV']);
    expect(host.textContent).toContain('What each step does is kept on that computer.');
    expect(all('.flow-actions button')).toHaveLength(0);
  });
  it('a change that is asked for is drawn on the line and saved only by a press', async () => {
    await draft();
    expect(api.sendChat).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'chat', text: expect.stringContaining('"One" (one)') }));
    expect(all('[data-change]').map((e) => e.dataset.change)).toEqual(['changed', 'new']);
    expect(q('[data-wire="stop:here/one:s:c"]')?.dataset.look).toBe('new');
    expect(api.updateWorkflow).not.toHaveBeenCalled();
    await click('[data-proposal-yes]');
    expect(api.updateWorkflow).toHaveBeenCalledTimes(1);
    expect(api.setSessionOptions).toHaveBeenLastCalledWith('chat', { automationAnswers: { old: { did: 'kept' }, c1: { did: 'kept', workflowId: 'one' } } }, { chatOnly: true });
    expect(host.textContent).toContain('Saved. The next run uses it.');
  });
  it('Undo puts back only what the change touched, and not over a later change', async () => {
    await draft();
    await click('[data-proposal-yes]');
    await click('.flow-acts .btn-outline');
    expect(api.updateWorkflow).toHaveBeenLastCalledWith('one', { triggers: wf('one', 'One').triggers, steps: wf('one', 'One').steps });
    await act(async () => useFlowScope.setState({ undo: { id: 'one', name: 'One', back: { name: 'x' }, kept: '["someone else"]' }, saying: { text: '', undo: true } }));
    const times = api.updateWorkflow.mock.calls.length;
    await click('.flow-acts .btn-outline');
    expect(api.updateWorkflow).toHaveBeenCalledTimes(times);
    expect(host.textContent).toContain('It was changed again since');
  });
  it('turning a draft down leaves everything as it was', async () => {
    await draft();
    await click('[data-proposal-no]');
    expect(api.updateWorkflow).not.toHaveBeenCalled();
    expect(all('[data-change]')).toHaveLength(0);
    expect(useFlowScope.getState()).toMatchObject({ draft: null, open: 'here/one' });
  });
  it('a new automation stands on this computer until it is turned on', async () => {
    await type('Every morning, sum up my mail');
    await act(async () => agent({ type: 'tool_result', sessionId: 'chat', result: { toolCallId: 'c2', output: '', automation: { kind: 'new', at: 1, draft: { name: 'Morning mail', triggers: [{ id: 'q', kind: 'schedule', cron: '0 8 * * *' }], steps: [{ id: 's', name: 'Read', kind: 'prompt', run: 'Read.' }] } } } }));
    expect(q('[data-flow-item="draft"]')?.textContent).toContain('Morning mail');
    expect(all('[data-change="new"]')).toHaveLength(2);
    await click('[data-proposal-no]');
    expect(q('[data-flow-item="draft"]')).toBeNull();
  });
  it('a reply for a place the person has left does not come after them', async () => {
    await click('[data-flow-item="here/one"]');
    await type('Make it quicker');
    await click('[data-flow-item="here/two"]');
    await act(async () => agent({ type: 'text', sessionId: 'chat', delta: 'About One.' }));
    expect(host.textContent).not.toContain('About One.');
  });
  it('Escape goes out one level at a time', async () => {
    await click('[data-flow-item="here/one"]');
    await click('[data-flow-stop="s:a"]');
    expect(host.textContent).toContain('Read the mail.');
    const esc = () => act(async () => { q('[data-flow-ask] input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    await esc();
    expect(useFlowScope.getState()).toMatchObject({ step: null, open: 'here/one' });
    await esc();
    expect(useFlowScope.getState().open).toBeNull();
  });
  it('a press belongs to what it started on, even when the map moved before it was let go', async () => {
    await click('[data-flow-item="here/one"]');
    const stage = q('[data-flow-canvas]')!;
    const press = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); stage.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const stop = q('[data-flow-stop]')!;
    await press(stop);
    expect(useFlowScope.getState()).toMatchObject({ open: 'here/one', step: stop.dataset.flowStop });
    await press(stage);
    expect(useFlowScope.getState()).toMatchObject({ open: 'here/one', step: null });
  });
  it('another computer\'s open automation waits for that computer to answer again', async () => {
    await click('[data-flow-item="far/x"]');
    await act(async () => root.unmount());
    let say: (v: unknown) => void = () => {};
    api.computerRead.mockImplementation((_id: string, channel: string) => (channel === 'workflows:list' ? new Promise((r) => { say = r; }) : Promise.resolve([])) as never);
    root = createRoot(host);
    await act(async () => root.render(<FlowPage page="automations" onEdit={() => {}} onRunners={() => {}} />));
    expect(useFlowScope.getState().open).toBe('far/x');
    await act(async () => { say([]); await new Promise((r) => setTimeout(r, 80)); });
    expect(useFlowScope.getState().open).toBeNull();
    api.computerRead.mockImplementation(async (_id: string, channel: string) => (channel === 'workflows:list' ? [{ id: 'x', name: 'Far away', enabled: true, shape: ['start:schedule', 'action:gmail'] }] : []));
  });
  it('a step says whose result it uses by name', async () => {
    const app = { id: 'b', name: 'Write it', kind: 'action', run: 'gmail.createDraft', params: { body: '{{steps.a.output}}' } };
    workflows = [wf('one', 'One', { steps: [wf('one', 'One').steps[0], app] })];
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(<FlowPage page="automations" onEdit={() => {}} onRunners={() => {}} />));
    await click('[data-flow-item="here/one"]');
    await click('[data-flow-stop="s:b"]');
    expect(q('.flow-step-text')?.textContent).toBe('[Shows what "Read it" made]');
  });
  it('a chat that was deleted is not used again', async () => {
    await click('[data-flow-item="here/one"]');
    await type('Make it quicker');
    await act(async () => agent({ type: 'done', sessionId: 'chat', messageId: 'm' }));
    api.getSession.mockResolvedValueOnce(null as never);
    await type('And shorter');
    expect(api.createSession).toHaveBeenCalledTimes(2);
  });
  it('says so when no model is set up', async () => {
    useStore.setState({ providers: [], activeProviderId: null, activeModelId: null, refreshProviders: async () => {} } as never);
    await type('Make me a new one');
    expect(host.textContent).toContain('Choose a model first');
    expect(api.createSession).not.toHaveBeenCalled();
  });
});
