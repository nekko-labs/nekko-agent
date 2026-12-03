// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AutomationTask, ProcessesState, RunnerView } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { RunningMonitor } from './RunningMonitor.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
for (const k of ['pauseAnimations', 'unpauseAnimations', 'setCurrentTime']) (SVGElement.prototype as unknown as Record<string, unknown>)[k] ??= () => {};
(SVGElement.prototype as unknown as Record<string, unknown>).getCurrentTime ??= () => 0;
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;

const MB = 1024 ** 2;
const GB = 1024 ** 3;

/** What the daemon answered for the case that started this (#4008): a Claude Code chat whose script started esbuild. */
const PROCESSES: ProcessesState = {
  at: 0,
  view: {
    window: { bytes: 1.7 * GB, cpu: 0.4, count: 5 },
    service: { bytes: 440 * MB, cpu: 0.1, count: 2, processes: [{ pid: 20, name: 'nekkod', bytes: 380 * MB, cpu: 0.1, root: false }, { pid: 21, name: 'Nekko Agent', bytes: 60 * MB, cpu: 0, root: false }] },
    groups: [
      { owner: { kind: 'chat', sessionId: 'chat-a' }, app: 'Claude Code', bytes: 1.1 * GB, cpu: 12, count: 5, processes: [
        { pid: 34, name: 'esbuild', bytes: 688 * MB, cpu: 9, command: 'esbuild.exe --service=0.28.2 --ping', root: false },
        { pid: 31, name: 'claude', bytes: 300 * MB, cpu: 2, root: false },
        { pid: 33, name: 'node', bytes: 90 * MB, cpu: 1, command: 'node scripts/layout-evidence-integration.cjs', root: false },
        { pid: 32, name: 'bash', bytes: 8 * MB, cpu: 0, root: false },
        { pid: 30, name: 'cmd', bytes: 4 * MB, cpu: 0, root: true },
      ] },
      { owner: { kind: 'chat', sessionId: 'chat-auto' }, bytes: 200 * MB, cpu: 1, count: 1, processes: [{ pid: 50, name: 'pytest', bytes: 200 * MB, cpu: 1, root: false }] },
      { owner: { kind: 'model', modelId: 'qwen' }, bytes: 6 * GB, cpu: 0, count: 1, processes: [{ pid: 40, name: 'llama-server', bytes: 6 * GB, cpu: 0, root: true }] },
      { owner: { kind: 'terminal', id: 't1', name: 'PowerShell' }, bytes: 40 * MB, cpu: 0, count: 1, processes: [] },
      { owner: { kind: 'connector', id: 'fs', name: 'Filesystem' }, bytes: 30 * MB, cpu: 0, count: 1, processes: [] },
    ],
  },
};

const TASK: AutomationTask = { id: 'task-1', title: 'Nightly tests', kind: 'recurring', status: 'active', lastSessionId: 'chat-auto', runCount: 3, createdAt: 0 } as AutomationTask;
const engine = (resident: unknown[]) => ({ status: { running: true, resident, install: { binPath: '/x' } } as never, models: [{ id: 'qwen', name: 'Qwen3 8B' }] as never });
const RUNNER = { config: { id: 'r1', label: 'mac-mini' }, slots: [{ state: 'running', job: { repo: 'nekko-labs/nekko-agent', job: 'test (macos)' }, since: 1000 }, { state: 'idle', job: null, since: 0 }] } as unknown as RunnerView;

let root: Root | null = null;
let host: HTMLElement;
const nekko = { processesStop: vi.fn(async () => ({ ok: true, stopped: 1 })), unloadModel: vi.fn(async () => ({ ok: true })) };

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  vi.stubGlobal('nekko', nekko);
  useStore.setState({ sessions: [{ id: 'chat-a', title: 'Immersive artifacts' }, { id: 'chat-auto', title: 'Nightly tests run' }] as never, pushToast: vi.fn() as never });
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function render(props: Partial<React.ComponentProps<typeof RunningMonitor>> = {}) {
  root = createRoot(host);
  act(() => root!.render(<RunningMonitor tasks={[]} running={new Set()} now={1300_000} initial={{ processes: PROCESSES, engine: engine([]), runners: [] }} {...props} />));
  return host;
}
const sections = () => [...host.querySelectorAll('[data-running-section]')].map((s) => s.getAttribute('data-running-section'));

describe('Running monitor', () => {
  it('shows the app itself first, then each chat\'s programs, the largest first', () => {
    render();
    expect(sections()).toEqual(['nekko', 'agents']);
    const nekkoText = host.querySelector('[data-running-section="nekko"]')!.textContent!;
    expect(nekkoText).toContain('App window');
    expect(nekkoText).toContain('Nekko Agent Service');
    expect(nekkoText).toContain('Terminals · 1');
    expect(nekkoText).toContain('Connectors · 1');
    const chat = host.querySelector('[data-running-chat="chat-a"]')!;
    expect(chat.textContent).toContain('Immersive artifacts');
    expect(chat.textContent).toContain('Claude Code');
    const rows = [...chat.querySelectorAll('[data-running-process]')];
    expect(rows.map((r) => r.querySelector('.running-monitor__name')!.textContent)).toEqual(['esbuild', 'claude', 'node']);
    expect(rows[0].getAttribute('title')).toBe('esbuild.exe --service=0.28.2 --ping');
    expect(chat.textContent).toContain('2 more');
  });

  it('opens the chat behind a process', () => {
    const onOpenChat = vi.fn();
    render({ onOpenChat });
    act(() => (host.querySelector('[data-running-chat="chat-a"] .running-monitor__link') as HTMLButtonElement).click());
    expect(onOpenChat).toHaveBeenCalledWith('chat-a');
  });

  it('stops a process the agent started, but not the agent app itself', async () => {
    render();
    const chat = host.querySelector('[data-running-chat="chat-a"]')!;
    act(() => (chat.querySelector('.running-monitor__more') as HTMLButtonElement).click());
    expect(chat.querySelector('[data-running-process="30"] .running-monitor__stop')).toBeNull();
    await act(async () => (chat.querySelector('[data-running-process="34"] .running-monitor__stop') as HTMLButtonElement).click());
    expect(nekko.processesStop).toHaveBeenCalledWith(34);
    expect(useStore.getState().pushToast).toHaveBeenCalledWith('success', 'Stopped esbuild.');
  });

  it('shows Local models only while a model is loaded, idle ones included, with Unload and no Recent list', async () => {
    render();
    expect(sections()).not.toContain('localModels');
    act(() => root!.unmount());
    render({ initial: { processes: PROCESSES, engine: engine([{ id: 'qwen', loadedOn: 'gpu', gpuLayers: 36, totalLayers: 36 }]), runners: [] } });
    const models = host.querySelector('[data-running-section="localModels"]')!;
    expect(models.textContent).toContain('Qwen3 8B');
    expect(models.textContent).toContain('on GPU · 36/36 layers');
    expect(models.textContent).toContain('6.0 GB');
    expect(models.textContent).not.toContain('Recent');
    await act(async () => (models.querySelector('[data-local-model-unload="qwen"]') as HTMLButtonElement).click());
    expect(nekko.unloadModel).toHaveBeenCalledWith('nekko-engine', 'qwen');
  });

  it('shows Automations only while one runs, with its chat, and keeps that chat out of Agents', () => {
    const onOpenChat = vi.fn();
    render({ tasks: [TASK], running: new Set(['chat-auto']), onOpenChat, initial: { processes: PROCESSES, engine: engine([]), runners: [RUNNER] } });
    expect(sections()).toEqual(['nekko', 'agents', 'automations']);
    const auto = host.querySelector('[data-running-section="automations"]')!;
    expect(auto.textContent).toContain('Nightly tests');
    expect(auto.textContent).toContain('200 MB');
    expect(auto.textContent).toContain('test (macos)');
    expect(auto.textContent).toContain('5 min');
    expect(host.querySelector('[data-running-chat="chat-auto"]')).toBeNull();
    act(() => (auto.querySelector('[data-running-task="task-1"] button') as HTMLButtonElement).click());
    expect(onOpenChat).toHaveBeenCalledWith('chat-auto');
    // A scheduled task that is not running is not shown.
    act(() => root!.unmount());
    render({ tasks: [TASK], running: new Set() });
    expect(sections()).not.toContain('automations');
  });

  it('says so when nothing but the app is running', () => {
    render({ initial: { processes: { at: 0, view: { ...PROCESSES.view, groups: [] } }, engine: engine([]), runners: [] } });
    expect(sections()).toEqual(['nekko']);
    expect(host.querySelector('[data-running-quiet]')!.textContent).toBe('No agent work, models or automations running.');
  });

  it('leaves the app and agents out where the host does not report processes', () => {
    render({ initial: { processes: null, engine: engine([{ id: 'qwen' }]), runners: [] } });
    expect(sections()).toEqual(['localModels']);
  });
});
