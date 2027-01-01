// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DEFAULT_RUNNER_SETTINGS } from '@nekko-agent/shared';
import { WorkflowEditor } from '../components/WorkflowEditor';
import { useFlowScope } from '../components/flow/flowScope';
import { useStore } from '../store';
import { whatIDidTask } from '../whatIDid';
import { WorkflowsView } from './WorkflowsView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const base = { enabled: true, category: 'From chats', steps: [{ id: 'ask', kind: 'prompt', name: 'Ask', run: 'Check it' }], createdAt: 1, updatedAt: 1 };
const flow = { ...base, id: 'flow', name: 'Build, then verify', triggers: [{ id: 't', kind: 'manual' }] };
const chat = { ...base, id: 'chat', name: 'Check the price', triggers: [{ id: 'u', kind: 'schedule', intervalMs: 3_600_000 }], chat: { sessionId: 's_1', moved: true } };
const over = { ...base, id: 'over', name: 'Remind me', enabled: false, ended: 'done', triggers: [{ id: 'v', kind: 'schedule', runAt: 1_000, cron: '0 0 1 1 *' }], chat: { sessionId: 's_2' } };
let root: Root;
let host: HTMLElement;
let workflows: unknown[];
let api: Record<string, unknown>;

const draw = async (node: React.ReactElement) => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root.render(node); });
  await act(async () => {});
};

beforeEach(() => {
  localStorage.clear();
  window.matchMedia ??= ((media: string) => ({ matches: false, media, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never;
  Object.assign(SVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });
  Element.prototype.scrollIntoView = () => {};
  workflows = [flow, chat, over];
  api = { listWorkflows: async () => ({ workflows, runs: [] }) };
  useFlowScope.getState().fit();
  window.nekko = new Proxy(api, {
    get(t, k: string) {
      if (k in t) return t[k];
      if (k.startsWith('on')) return () => () => {};
      if (k.startsWith('list')) return async () => [];
      return async () => null;
    },
  }) as never;
  useStore.setState({ settings: { providers: [], workspaces: [], mcpServers: [] }, workflowFocus: null } as never);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

const click = (selector: string) => act(async () => host.querySelector<HTMLElement>(selector)!.click());
const press = (text: string) => act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!.click());

it('draws the ones made in chats with the rest, and opens the chat from there', async () => {
  const openChatPane = vi.fn();
  useStore.setState({ openChatPane } as never);
  await draw(<WorkflowsView />);
  expect(host.querySelectorAll('[data-flow-item]')).toHaveLength(3);
  expect(host.querySelector('[role=tab]')).toBeNull();
  await click('[data-flow-item="here/chat"]');
  await press('Open chat');
  expect(openChatPane).toHaveBeenCalledWith('s_1');
});

it('copies and deletes an automation from the map, and deletes nothing without a yes', async () => {
  const deleteWorkflow = vi.fn(async () => ({ workflows, runs: [] })), duplicateWorkflow = vi.fn(async () => null);
  Object.assign(api, { deleteWorkflow, duplicateWorkflow });
  await draw(<WorkflowsView />);
  await click('[data-flow-item="here/flow"]');
  await press('Duplicate');
  expect(duplicateWorkflow).toHaveBeenCalledWith('flow');
  const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
  await click('[data-flow-delete]');
  expect(deleteWorkflow).not.toHaveBeenCalled();
  ask.mockReturnValue(true);
  await click('[data-flow-delete]');
  expect(deleteWorkflow).toHaveBeenCalledWith('flow');
  ask.mockRestore();
});

it('a start says which repository, events and branches it listens to', async () => {
  workflows = [{ ...flow, triggers: [{ id: 'g', kind: 'git', provider: 'github', events: ['push'], repo: 'acme/site', branches: ['main'] }, { id: 'h', kind: 'connector', connector: 'github', event: 'pr_opened' }] }];
  await draw(<WorkflowsView />);
  await click('[data-flow-item="here/flow"]');
  await click('[data-flow-stop="t:g"]');
  const said = host.querySelector('[data-flow-full="t:g"]')!.textContent!;
  for (const words of ['Listens toacme/site', 'EventsPush', 'Branchesmain']) expect(said).toContain(words);
  await click('[data-flow-stop="t:h"]');
  expect(host.querySelector('[data-flow-full="t:h"]')!.textContent).toContain('Every repository it can see');
});

it('History keeps all attempts and their chats, even when a step was deleted', async () => {
  const startedAt = Date.now() - 10000;
  const older = { id: 'old', workflowId: flow.id, status: 'success', triggerKind: 'manual', startedAt, steps: [
    { stepId: 'ask', status: 'failure', attempt: 1, startedAt, output: 'Partial answer', error: 'Timed out', sessionId: 'first-chat' },
    { stepId: 'ask', status: 'success', attempt: 2, startedAt, output: 'Final answer', sessionId: 'retry-chat' },
    { stepId: 'removed', status: 'success', attempt: 1, startedAt, output: 'Saved answer from removed step', sessionId: 'removed-chat' },
  ] };
  const latest = { ...older, id: 'latest', startedAt: startedAt + 5000, steps: [] };
  api.listWorkflows = async () => ({ workflows, runs: [latest, older] });
  const openChatPane = vi.fn();
  useStore.setState({ openChatPane } as never);
  await draw(<WorkflowsView />);
  await click('[data-flow-item="here/flow"]');
  await click('[data-run-id="old"]');
  await click('[data-flow-stop="s:ask"]');
  const output = () => [...host.querySelectorAll('[data-flow-output]')].map((el) => el.textContent);
  expect(output()).toEqual(['Partial answer', 'Final answer']);
  expect(host.querySelector('[data-flow-error]')?.textContent).toBe('Timed out');
  for (const button of [...host.querySelectorAll('button')].filter((b) => b.textContent === 'Open chat')) {
    await act(async () => button.click());
  }
  await click('[data-flow-stop="s:removed"]');
  expect(output()).toEqual(['Saved answer from removed step']);
  await press('Open chat');
  expect(openChatPane.mock.calls).toEqual([['first-chat'], ['retry-chat'], ['removed-chat']]);
  await press('Show the latest run');
  expect(host.querySelector('[data-flow-stop="s:removed"]')).toBeNull();
  expect(output()).toEqual([]);
});

it.each([
  [2, 1, 'tags: [studio, macos, arm64]\ntags: [studio-linux, linux, arm64]'],
  [0, 1, 'tags: [studio-linux, linux, arm64]'],
  [2, 0, 'tags: [studio, macos, arm64]'],
])('uses configured tags for an idle GitLab runner with %i macOS and %i Linux slots', async (macosSlots, linuxSlots, tags) => {
  api.listRunners = async () => [{
    provider: 'gitlab', config: { id: 'gl', scope: { kind: 'org', org: 'acme' }, label: 'studio', settings: { ...DEFAULT_RUNNER_SETTINGS, macosSlots, linuxSlots } },
    state: 'ready', slots: [], reasons: [], host: {}, today: { jobs: 0, seconds: 0 }, repos: [], recent: [],
  }];
  await draw(<WorkflowsView />);
  expect(host.querySelector('[data-flow-app="gitlab"]')).not.toBeNull();
  await click('[data-flow-item="here/ci:gl"]');
  await click('[data-flow-stop="t:job"]');
  const details = host.querySelector('[data-flow-full="t:job"]')!;
  expect(details.querySelector('dd.font-mono')?.textContent).toBe(tags);
  expect(details.textContent).not.toContain('runs-on');
});

it('a CI runner says what it is for, and each of its steps opens', async () => {
  const view = {
    provider: 'github',
    config: { id: 'r1', scope: { kind: 'org', org: 'acme' }, label: 'nekko-cloud-mac', settings: { ...DEFAULT_RUNNER_SETTINGS, enabled: true } }, state: 'waiting', slots: [], reasons: ['onBattery'], available: 1, limit: null, awake: false, error: null,
    today: { jobs: 2, seconds: 600 }, host: { ramMb: 0, cores: 0, recommendedMemoryMb: 0, runnerMemoryMb: 0, cpusPerVm: 6, onBattery: null, batteryPct: null, networkId: null, networkTrusted: false }, repos: ['acme/app', 'acme/site'], forkApprovalOpen: false, suggestedSize: null,
    recent: [{ ts: 1, runnerId: 'r1', repo: 'acme/app', workflow: 'CI', job: 'build', result: 'finished', seconds: 300, reason: [] }],
  };
  api.listRunners = async () => [view];
  await draw(<WorkflowsView />);
  expect(host.querySelector('[data-flow-item="here/ci:r1"]')!.textContent).toContain('CI jobs for acme');
  await click('[data-flow-item="here/ci:r1"]');
  expect(host.querySelectorAll('[data-flow-full]')).toHaveLength(4);
  await click('[data-flow-stop="t:job"]');
  const listens = host.querySelector('[data-flow-details]')!.textContent!;
  for (const words of ['acme/app\nacme/site', 'runs-on: [self-hosted, macOS, ARM64, nekko-cloud-mac]', 'on battery']) expect(listens).toContain(words);
  await click('[data-flow-stop="s:run"]');
  expect(host.querySelector('[data-flow-recent]')!.textContent).toBe('acme/app · CI · build · finished · 5 min');
  await press('CI runner settings');
  expect(host.querySelector('[data-ci-runners]')).not.toBeNull();
  await click('[data-runners-back]');
  expect(host.querySelector('[data-flow-page]')).not.toBeNull();
});

it('what the app set up says what it does, and can be paused or removed', async () => {
  const task = { ...whatIDidTask('day'), id: 't1', status: 'active', createdAt: 1, runCount: 1, lastRunAt: 1, nextRunAt: Date.now() + 9e6 };
  const updateTask = vi.fn(async () => []), deleteTask = vi.fn(async () => []);
  Object.assign(api, { listTasks: async () => [task], updateTask, deleteTask });
  useStore.setState({ systemAutomationsFocus: true });
  await draw(<WorkflowsView />);
  expect(host.querySelector('[data-flow-tag="kind"]')?.textContent).toContain('Built in');
  await click('[data-flow-item="here/t1"]');
  expect(host.querySelector('[data-flow-details]')!.textContent).toContain('Writes What I did for the last 24 hours from your chats, every day.');
  await press('Pause');
  expect(updateTask).toHaveBeenCalledWith('t1', { status: 'paused' });
  await press('Remove');
  expect(deleteTask).toHaveBeenCalledWith('t1');
});

it('shows a once time to change, and clearing it brings back repeating', async () => {
  await draw(<WorkflowEditor workflow={over as never} workflows={[]} skills={[]} onClose={() => {}} onSave={() => {}} />);
  const time = () => document.querySelector<HTMLInputElement>('input[type="datetime-local"]')!;
  expect(new Date(time().value).getTime()).toBe(0);
  expect(document.querySelector('input[placeholder="0 3 * * *"]')).toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(time(), '');
    time().dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(document.querySelector<HTMLInputElement>('input[placeholder="0 3 * * *"]')!.value).toBe('');
});
