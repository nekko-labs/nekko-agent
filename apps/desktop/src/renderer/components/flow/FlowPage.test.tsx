// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Workflow } from '@nekko-agent/shared';

vi.mock('../WorkflowEditor.js', () => ({ WorkflowModelField: () => null }));

import { startAgentSubscription } from '../../agentSubscription.js';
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
    createSession: vi.fn(async () => ({ id: 'chat' })), setSessionOptions: vi.fn(async () => ({})), getSession: vi.fn(async () => ({ messages: [] }) as object), listModels: vi.fn(async (_id: string) => [{ id: 'other' }]), abortChat: vi.fn(async () => {}), subscribeAgentEvents: vi.fn(), sendChat: vi.fn(async () => {}),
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
  /** What the engine saved of the answer to "x". */
  const saved = (...messages: object[]) => api.getSession.mockResolvedValue({ messages: [{ id: 'u', role: 'user', content: 'x' }, ...messages] });
  const draft = async () => {
    await click('[data-flow-item="here/one"]');
    await type('Weekdays at 10, and tell Slack');
    await act(async () => agent({ type: 'tool_result', sessionId: 'chat', result: { toolCallId: 'c1', output: '', automation: { kind: 'change', at: 1, workflowId: 'one', name: 'One', updatedAt: 5, patch } } }));
    await act(async () => { agent({ type: 'text', sessionId: 'chat', delta: 'It starts at 10.' }); agent({ type: 'done', sessionId: 'chat', messageId: 'm' }); });
  };
  beforeEach(async () => {
    vi.clearAllMocks();
    api.getSession.mockResolvedValue({ messages: [], automationAnswers: { old: { did: 'kept' } } });
    forgetChats();
    workflows = [wf('one', 'One'), wf('two', 'Two', { steps: [{ id: 'z', name: 'Look', kind: 'shell', run: 'ls' }], lastStatus: 'failure' })];
    (window as unknown as { nekko: unknown }).nekko = api;
    useStore.setState({ providers: [{ id: 'p', kind: 'openai-compat', label: 'P', baseUrl: '', enabled: true, auth: 'none' }] as never, activeProviderId: 'p', activeModelId: 'm', sessions: [], hasFleet: false, computers: [{ id: 'far', name: 'Tower', state: 'online', change: true, read: true }] as never });
    useFlowScope.getState().fit();
    useFlowScope.setState({ across: false });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<FlowPage page="automations" onEdit={() => {}} onRunners={() => {}} />));
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

  it('shares outstanding reads across revisits, then refreshes after a reply', async () => {
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => { finish = resolve; });
    const read = vi.fn(async () => { await wait; return []; });
    Object.assign(window, { nekko: { ...api, computerRead: read } });
    vi.clearAllMocks();
    const visit = async () => {
      await act(async () => root.render(null));
      await act(async () => root.render(<FlowPage page="automations" snapshot={{ workflows, runs: [] }} onEdit={() => {}} onRunners={() => {}} />));
    };
    for (let lap = 0; lap < 5; lap++) await visit();
    expect(read).toHaveBeenCalledTimes(2);
    expect(api.listWorkflows).not.toHaveBeenCalled();
    expect(api.onWorkflowsUpdated).not.toHaveBeenCalled();
    expect(q('[data-flow-item="here/one"]')).not.toBeNull();
    await act(async () => finish());
    await visit();
    expect(read).toHaveBeenCalledTimes(4);
  });
  it('draws both computers\' automations, and an app they share once', () => {
    expect(all('[data-flow-item]').map((e) => e.dataset.flowItem)).toEqual(['here/one', 'here/two', 'far/x']);
    expect(all('[data-flow-app="gmail"]')).toHaveLength(1);
    expect(all('[data-wire^="use:"]')).toHaveLength(2);
  });
  it('opens a person’s fold even when it contains 30 automations', async () => {
    const short = Array.from({ length: 30 }, (_, n) => wf(`job-${n}`, `Job ${n}`, { steps: [] }));
    await act(async () => {
      useFlowScope.setState({ across: true });
      root.render(<FlowPage page="automations" snapshot={{ workflows: short, runs: [] }} onEdit={() => {}} onRunners={() => {}} />);
    });
    expect(all('[data-flow-item^="here/"]')).toHaveLength(0);
    await click('[data-flow-fold="you"]');
    expect(q('[data-flow-fold="you"]')).toBeNull();
    expect(all('[data-flow-item^="here/"]')).toHaveLength(30);
  });
  it('shows the first rows of a large Top to bottom fold at a readable zoom', async () => {
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1100);
    try {
      const short = Array.from({ length: 30 }, (_, n) => wf(`job-${n}`, `Job ${n}`, { steps: [] }));
      await act(async () => root.render(<FlowPage key="short-canvas" page="automations" snapshot={{ workflows: short, runs: [] }} onEdit={() => {}} onRunners={() => {}} />));
      await click('[data-flow-fold="you"]');
      expect(q('.flow-world')?.hasAttribute('data-far')).toBe(false);
      const world = q('.flow-world')!;
      const first = q('[data-flow-item="here/job-0"]')!;
      const y = (element: HTMLElement) => Number(element.style.transform.match(/translate\([^,]+, (-?[\d.]+)px\)/)?.[1]);
      const top = y(world) + y(first) * Number(world.style.getPropertyValue('--flow-z'));
      expect(top).toBeGreaterThanOrEqual(0);
      expect(top).toBeLessThan(100);
    } finally {
      height.mockRestore();
      width.mockRestore();
    }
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
    expect(api.setSessionOptions).toHaveBeenLastCalledWith('chat', { automationAnswers: { c1: { did: 'kept', workflowId: 'one' } } }, { chatOnly: true });
    expect(host.textContent).toContain('Saved. The next run uses it.');
  });
  it('Undo puts back only what the change touched, and not over a later change', async () => {
    await draft();
    await click('[data-proposal-yes]');
    await click('.flow-acts .btn-outline');
    expect(api.updateWorkflow).toHaveBeenLastCalledWith('one', { triggers: wf('one', 'One').triggers, steps: wf('one', 'One').steps });
    await act(async () => useFlowScope.setState({ undo: { chat: 'chat', id: 'one', name: 'One', back: { name: 'x' }, kept: '["someone else"]' }, saying: { text: '', undo: true } }));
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
  it('a change that was taken back is not asked for again by the next message', async () => {
    await draft();
    await click('[data-proposal-yes]');
    await click('.flow-acts .btn-outline');
    await type('Ask me first');
    expect(api.sendChat).toHaveBeenLastCalledWith(expect.objectContaining({ text: expect.stringContaining('I took back your last change, so leave it out.\nAsk me first') }));
    await act(async () => agent({ type: 'done', sessionId: 'chat', messageId: 'm' }));
    await type('And at 9');
    expect(api.sendChat).toHaveBeenLastCalledWith(expect.objectContaining({ text: expect.not.stringContaining('took back') }));
  });
  it('Escape still goes out when what had the focus is gone', async () => {
    await draft();
    await click('[data-proposal-yes]');
    await click('.flow-acts .btn-outline');
    (document.activeElement as HTMLElement | null)?.blur();
    const esc = () => act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    await esc();
    expect(useFlowScope.getState()).toMatchObject({ saying: null, open: 'here/one' });
    await esc();
    expect(useFlowScope.getState().open).toBeNull();
  });
  it('a message with nothing tagged says where it was said', async () => {
    await type('Ask me before it posts');
    expect(api.sendChat).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'On my automations map:\n\nAsk me before it posts' }));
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
  it('what a step does and made is content on the page; Kitt only speaks about it', async () => {
    workflows = [wf('one', 'One', { toolAccess: 'read' }), wf('two', 'Two')];
    const run = { id: 'r', workflowId: 'one', status: 'success', triggerKind: 'schedule', startedAt: 1, endedAt: 9, steps: [{ stepId: 'a', status: 'success', attempt: 1, startedAt: 1, endedAt: 9001, output: 'Two people wait. ⟦PASS⟧', sessionId: 'c9' }] };
    api.listWorkflows.mockResolvedValue({ workflows, runs: [run] } as never);
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(<FlowPage page="automations" onEdit={() => {}} onRunners={() => {}} />));
    await click('[data-flow-item="here/one"]');
    // Nothing picked: every step, in full, and not a word from Kitt.
    expect(all('[data-flow-full]').map((e) => e.dataset.flowFull)).toEqual(['t:one-t', 's:a', 's:b']);
    expect(q('[data-flow-say]')).toBeNull();
    await click('[data-flow-stop="s:a"]');
    expect(all('[data-flow-full]')).toHaveLength(1);
    const full = q('[data-flow-details]')!.textContent!;
    for (const words of ['Read the mail.', 'It changes nothing.', 'Two people wait.', '9s']) expect(full).toContain(words);
    expect(full).not.toContain('⟦');
    await type('Make it shorter');
    await act(async () => agent({ type: 'text', sessionId: 'chat', delta: 'I can cut it to one line.' }));
    expect(q('[data-flow-say]')!.textContent).toContain('I can cut it to one line.');
    expect(q('[data-flow-about]')!.textContent).toBe('About Read it');
    expect(q('[data-flow-details]')!.textContent).toBe(full);
    api.listWorkflows.mockImplementation(async () => ({ workflows, runs: [] }));
  });
  it('steps run left to right unless turned, and the choice is kept', async () => {
    await act(async () => useFlowScope.getState().setAcross(true));
    expect(all('.flow-cell').length).toBeGreaterThan(5);
    await click('[data-flow-direction]');
    expect(all('.flow-cell')).toHaveLength(0);
    expect(localStorage.getItem('nekko.flowDirection')).toBe('down');
    await act(async () => useFlowScope.getState().setAcross(true));
    expect(localStorage.getItem('nekko.flowDirection')).toBe('across');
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
  it('tapping the stop it waits at keeps saying what it needs, beside what the step does', async () => {
    workflows = [wf('one', 'One', { needs: [{ kind: 'connector', id: 'gmail', label: 'Gmail', stepIds: ['b'] }] }), wf('two', 'Two')];
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await act(async () => root.render(<FlowPage page="automations" onEdit={() => {}} onRunners={() => {}} />));
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    await click('[data-flow-item="here/one"]');
    expect(q('[data-need="gmail"]')).not.toBeNull();
    await click('[data-flow-stop="s:b"]');
    expect(q('[data-need="gmail"]')).not.toBeNull();
    expect(q('[data-flow-full="s:b"]')).not.toBeNull();
    await click('[data-flow-stop="s:a"]');
    expect(q('[data-need="gmail"]')).toBeNull();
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
    expect(q('[data-flow-full]')?.textContent).toContain('[Shows what "Read it" made]');
  });
  it('a chat that was deleted is not used again', async () => {
    await click('[data-flow-item="here/one"]');
    await type('Make it quicker');
    await act(async () => agent({ type: 'done', sessionId: 'chat', messageId: 'm' }));
    api.getSession.mockResolvedValueOnce(null as never);
    await type('And shorter');
    expect(api.createSession).toHaveBeenCalledTimes(2);
  });
  it('takes its own chat\'s stream, and says what the chat says', async () => {
    const off = startAgentSubscription({ list: () => [], watch: () => () => {} });
    await click('[data-flow-item="here/one"]');
    await type('Run it at 9');
    expect(api.subscribeAgentEvents).toHaveBeenLastCalledWith(['chat']);
    saved({ id: 'a', role: 'assistant', content: 'Which days?' });
    await act(async () => agent({ type: 'done', sessionId: 'chat', messageId: 'a' }));
    expect(q('[data-flow-say]')?.textContent).toContain('Which days?');
    expect(api.subscribeAgentEvents).toHaveBeenLastCalledWith([]);
    off();
  });
  it('draws a draft it was not sent live from the saved chat, and says so when nothing came', async () => {
    await click('[data-flow-item="here/one"]');
    await type('Weekdays at 10');
    saved({ id: 't', role: 'tool', toolResult: { toolCallId: 'c1', output: '', automation: { kind: 'change', at: 1, workflowId: 'one', name: 'One', updatedAt: 5, patch } } });
    await act(async () => agent({ type: 'done', sessionId: 'chat', messageId: 'm' }));
    expect(q('[data-proposal-yes]')).not.toBeNull();
    await click('[data-proposal-no]');
    saved();
    await type('And shorter');
    await act(async () => agent({ type: 'done', sessionId: 'chat', messageId: 'm' }));
    expect(q('[data-flow-say]')?.textContent).toContain('No answer came back.');
  });
  it('an answer that takes long can be stopped, or watched in its chat', async () => {
    await click('[data-flow-item="here/one"]');
    await type('Make it quicker');
    expect(q('[data-flow-say]')?.textContent).toContain('Open chat');
    await click('[data-flow-stop-asking]');
    expect(api.abortChat).toHaveBeenCalledWith('chat');
    expect(q('[data-flow-say]')?.textContent).toContain('Stopped.');
    await type('Try again');
    expect(api.sendChat).toHaveBeenCalledTimes(2);
  });
  it('uses a model that can draft when the usual one is an agent app, and says so when there is none', async () => {
    const claude = { id: 'cc', kind: 'claude-code', label: 'Claude Code', baseUrl: '', enabled: true, auth: 'none' }, p = useStore.getState().providers[0];
    useStore.setState({ providers: [claude, p] as never, activeProviderId: 'cc', activeModelId: 'opus' });
    await type('Make me a new one');
    expect(api.sendChat).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'p', modelId: 'other' }));
    await click('[data-flow-stop-asking]');
    useStore.setState({ providers: [claude] as never });
    await type('Make me another');
    expect(host.textContent).toContain('Claude Code cannot change automations from here yet.');
    expect(api.sendChat).toHaveBeenCalledTimes(1);
  });
  it('says so when no model is set up', async () => {
    useStore.setState({ providers: [], activeProviderId: null, activeModelId: null, refreshProviders: async () => {} } as never);
    await type('Make me a new one');
    expect(host.textContent).toContain('Choose a model first');
    expect(api.createSession).not.toHaveBeenCalled();
  });
});
