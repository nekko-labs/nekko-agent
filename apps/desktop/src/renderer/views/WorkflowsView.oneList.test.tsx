// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { WorkflowEditor } from '../components/WorkflowEditor';
import { useStore } from '../store';
import { WorkflowsView } from './WorkflowsView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const base = { enabled: true, category: 'From chats', steps: [{ id: 'ask', kind: 'prompt', name: 'Ask', run: 'Check it' }], createdAt: 1, updatedAt: 1 };
const flow = { ...base, id: 'flow', name: 'Build, then verify', triggers: [{ id: 't', kind: 'manual' }] };
const chat = { ...base, id: 'chat', name: 'Check the price', triggers: [{ id: 'u', kind: 'schedule', intervalMs: 3_600_000 }], chat: { sessionId: 's_1', moved: true } };
const over = { ...base, id: 'over', name: 'Remind me', enabled: false, ended: 'done', triggers: [{ id: 'v', kind: 'schedule', runAt: 1_000, cron: '0 0 1 1 *' }], chat: { sessionId: 's_2' } };
let root: Root;
let host: HTMLElement;
let workflows: unknown[];

const draw = async (node: React.ReactElement) => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root.render(node); });
  await act(async () => {});
  await act(async () => [...host.querySelectorAll<HTMLElement>('[role=tab]')].find((b) => b.textContent === 'List')?.click());
};

beforeEach(() => {
  localStorage.clear();
  window.matchMedia ??= ((media: string) => ({ matches: false, media, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never;
  Object.assign(SVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });
  Element.prototype.scrollIntoView = () => {};
  workflows = [flow, chat, over];
  window.nekko = new Proxy({ listWorkflows: async () => ({ workflows, runs: [] }) } as Record<string, unknown>, {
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

const row = (id: string) => host.querySelector(`[data-workflow-row="${id}"]`)!;
const button = (within: Element, text: string) => [...within.querySelectorAll('button')].find((b) => b.textContent === text);

it('lists the ones made in chats with the rest, and opens the chat from the row', async () => {
  const openChatPane = vi.fn();
  useStore.setState({ openChatPane } as never);
  await draw(<WorkflowsView />);
  expect(host.querySelectorAll('[data-workflow-row]')).toHaveLength(3);
  expect(button(row('flow'), 'Chat')).toBeUndefined();
  expect(row('over').textContent).toContain('done');
  await act(async () => button(row('chat'), 'Chat')!.click());
  expect(openChatPane).toHaveBeenCalledWith('s_1');
});

it('says once that they joined the list, and never where none did', async () => {
  await draw(<WorkflowsView />);
  const note = host.querySelector('[data-one-list]')!;
  expect(note.textContent).toContain('All 3 of your automations, in one list');
  await act(async () => button(note, 'Got it')!.click());
  expect(host.querySelector('[data-one-list]')).toBeNull();
  act(() => root.unmount()); host.remove();
  await draw(<WorkflowsView />);
  expect(host.querySelector('[data-one-list]')).toBeNull();

  localStorage.clear(); workflows = [flow, over];
  act(() => root.unmount()); host.remove();
  await draw(<WorkflowsView />);
  expect(host.querySelector('[data-one-list]')).toBeNull();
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
