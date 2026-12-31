// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AutomationTask, ProcessesState, RunnerView } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { RunningMonitor, resetRunningOpen, useRunningSummary, type RunningSummary } from './RunningMonitor.js';
import { recordCallUsage, resetTokenRate } from '../tokenRate.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
for (const k of ['pauseAnimations', 'unpauseAnimations', 'setCurrentTime']) (SVGElement.prototype as unknown as Record<string, unknown>)[k] ??= () => {};
(SVGElement.prototype as unknown as Record<string, unknown>).getCurrentTime ??= () => 0;
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;

const MB = 1024 ** 2;
const GB = 1024 ** 3;

/** What the daemon answered for the case that started this (#4008): a Claude Code chat whose script started esbuild, and Playwright's Chromium. */
const PROCESSES: ProcessesState = {
  at: 0,
  view: {
    window: { bytes: 1.7 * GB, cpu: 0.4, count: 5 },
    service: { bytes: 440 * MB, cpu: 0.1, count: 2, processes: [{ pid: 20, name: 'nekkod', bytes: 380 * MB, cpu: 0.1, root: false }, { pid: 21, name: 'Nekko Agent', bytes: 60 * MB, cpu: 0, root: false }] },
    groups: [
      { owner: { kind: 'chat', sessionId: 'chat-a' }, app: 'Claude Code', bytes: 1.4 * GB, cpu: 12, gpu: 3, count: 8, processes: [
        { pid: 34, name: 'esbuild', bytes: 688 * MB, cpu: 9, command: 'esbuild.exe --service=0.28.2 --ping', root: false },
        { pid: 31, name: 'claude', bytes: 300 * MB, cpu: 2, root: false },
        { pid: 36, name: 'chrome', bytes: 200 * MB, cpu: 0.5, gpu: 3, root: false, browser: 35 },
        { pid: 35, name: 'chrome', bytes: 120 * MB, cpu: 0.2, root: false, browser: 35, command: 'C:\\ms-playwright\\chromium-1200\\chrome.exe --headless' },
        { pid: 33, name: 'node', bytes: 90 * MB, cpu: 1, command: 'node scripts/layout-evidence-integration.cjs', root: false },
        { pid: 37, name: 'Nekko Agent', bytes: 18 * MB, cpu: 0, command: 'Nekko Agent.exe nekko.js mcp', root: false },
        { pid: 32, name: 'bash', bytes: 8 * MB, cpu: 0, root: false },
        { pid: 30, name: 'cmd', bytes: 4 * MB, cpu: 0, root: true },
      ] },
      { owner: { kind: 'chat', sessionId: 'chat-auto' }, bytes: 200 * MB, cpu: 1, count: 1, processes: [{ pid: 50, name: 'pytest', bytes: 200 * MB, cpu: 1, root: false }] },
      { owner: { kind: 'model', modelId: 'qwen' }, bytes: 6 * GB, cpu: 0, gpu: 41, count: 1, processes: [{ pid: 40, name: 'llama-server', bytes: 6 * GB, cpu: 0, gpu: 41, root: true }] },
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
  localStorage.clear();
  resetRunningOpen();
  useStore.setState({ sessions: [{ id: 'chat-a', title: 'Immersive artifacts' }, { id: 'chat-auto', title: 'Nightly tests run' }] as never, pushToast: vi.fn() as never });
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
  resetTokenRate();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function render(props: Partial<React.ComponentProps<typeof RunningMonitor>> = {}) {
  root = createRoot(host);
  act(() => root!.render(<RunningMonitor tasks={[]} running={new Set()} now={1300_000} initial={{ processes: PROCESSES, engine: engine([]), runners: [] }} {...props} />));
  return host;
}
const sections = () => [...host.querySelectorAll('[data-running-section]')].map((s) => s.getAttribute('data-running-section'));
const section = (name: string) => host.querySelector(`[data-running-section="${name}"]`)!;
const summary = (name: string) => section(name).querySelector('.running-monitor__summary') as HTMLButtonElement;
const isOpen = (el: Element) => el.querySelector('.running-fold')!.hasAttribute('data-open');

describe('Running monitor', () => {
  it('folds core helpers by purpose, preserving counts and leaving chat work outside Nekko', async () => {
    const processes = structuredClone(PROCESSES);
    const { service, groups } = processes.view;
    const row = (pid: number, name: string) => ({ pid, name, bytes: MB, cpu: 0, root: false });
    service.processes.push(row(100, 'git'), row(101, 'git-remote-https'), row(102, 'hypergate'), row(103, 'pytest'));
    service.bytes += 4 * MB;
    service.count += 4;
    const chat = groups.find(g => g.owner.kind === 'chat' && g.owner.sessionId === 'chat-a')!;
    chat.processes.push(row(104, 'git'), row(105, 'vitest'));
    chat.count += 2;
    chat.bytes += 2 * MB;
    const onOpenChat = vi.fn();
    render({ initial: { processes, engine: engine([]), runners: [] }, onOpenChat });
    act(() => summary('nekko').click());
    const git = section('nekko').querySelector('[data-running-core="Git manager"]')!;
    expect(git.querySelector('button')!.textContent).toBe('Git manager · 22 MB');
    expect(isOpen(git)).toBe(false);
    act(() => git.querySelector('button')!.click());
    expect(isOpen(git)).toBe(true);
    expect(git.textContent).toContain('git-remote-https · 101');
    expect(section('nekko').textContent).not.toMatch(/104|pytest|vitest/i);
    expect(section('nekko').textContent).toContain('Connections · 2');
    expect(section('harnesses').textContent).toContain('Unassigned');
    act(() => summary('agents').click());
    const agent = section('agents').querySelector('[data-running-chat="chat-a"]')!;
    act(() => agent.querySelector('button')!.click());
    act(() => agent.querySelector<HTMLButtonElement>('.running-monitor__more')!.click());
    expect(agent.querySelector('[data-running-process="105"]')!.textContent).toContain('Vitest');
    expect(agent.querySelector('[data-running-process="104"]')!.textContent).toContain('git');
    act(() => summary('harnesses').click());
    const runner = section('harnesses').querySelector('[data-running-harness="105"]')!;
    act(() => runner.querySelector('button')!.click());
    expect(onOpenChat).toHaveBeenCalledWith('chat-a');
    await act(async () => runner.querySelector<HTMLButtonElement>('.running-monitor__stop')!.click());
    expect(nekko.processesStop).toHaveBeenCalledWith(105);
  });
  it('starts folded: one line per kind, each with what it uses', () => {
    render();
    expect(sections()).toEqual(['nekko', 'agents', 'localModels', 'harnesses', 'browsers']);
    expect(host.querySelector('[data-running-total]')!.textContent).toBe('Total9.8 GB · CPU 14% · GPU 44%');
    // Nekko is the app itself: the window, the service, terminals and connectors, not what agents run.
    expect(summary('nekko').textContent).toBe('Nekko2.2 GB · CPU 0.5%');
    expect(summary('agents').textContent).toBe('Agents · 21.6 GB · CPU 13% · GPU 3%');
    expect(summary('browsers').textContent).toBe('Browsers · 1320 MB · CPU 0.7% · GPU 3%');
    for (const name of sections()) {
      expect(summary(name!).getAttribute('aria-expanded')).toBe('false');
      expect(isOpen(section(name!))).toBe(false);
    }
  });

  it('opens a line to its rows, and remembers it', () => {
    render();
    act(() => summary('nekko').click());
    expect(summary('nekko').getAttribute('aria-expanded')).toBe('true');
    expect(isOpen(section('nekko'))).toBe(true);
    const nekkoText = section('nekko').textContent!;
    expect(nekkoText).toContain('App window');
    expect(nekkoText).toContain('Nekko Agent Service');
    expect(nekkoText).toContain('Terminals · 1');
    expect(nekkoText).toContain('Connections · 1');
    act(() => root!.unmount());
    render();
    expect(isOpen(section('nekko'))).toBe(true);
    expect(isOpen(section('agents'))).toBe(false);
  });

  it('shows an agent as one line that opens to its processes, named for what they are', () => {
    render();
    act(() => summary('agents').click());
    const chat = host.querySelector('[data-running-chat="chat-a"]')!;
    expect(chat.querySelector('.running-monitor__chat-title')!.textContent).toBe('Immersive artifacts');
    expect(chat.querySelector('.running-monitor__app')!.textContent).toBe('Claude Code');
    expect(isOpen(chat)).toBe(false);
    act(() => (chat.querySelector('.running-monitor__agent') as HTMLButtonElement).click());
    expect(isOpen(chat)).toBe(true);
    const lines = [...chat.querySelectorAll('[data-running-line]')];
    expect(lines.map((r) => r.querySelector('.running-monitor__name')!.textContent)).toEqual(['Claude Code', 'esbuild', 'Chromium (Playwright), headless', 'Test harness', 'Nekko MCP server', 'Shells · 1']);
    expect(lines[1].getAttribute('title')).toBe('esbuild.exe --service=0.28.2 --ping');
  });

  it('opens the chat behind an agent', () => {
    const onOpenChat = vi.fn();
    render({ onOpenChat });
    act(() => (host.querySelector('[data-running-chat="chat-a"] .running-monitor__open-chat') as HTMLButtonElement).click());
    expect(onOpenChat).toHaveBeenCalledWith('chat-a');
  });

  it('stops a process the agent started, but not the agent app or its shells', async () => {
    render();
    const chat = host.querySelector('[data-running-chat="chat-a"]')!;
    expect(chat.querySelector('[data-running-line="app"] .running-monitor__stop')).toBeNull();
    expect(chat.querySelector('[data-running-line="shells"] .running-monitor__stop')).toBeNull();
    await act(async () => (chat.querySelector('[data-running-process="34"] .running-monitor__stop') as HTMLButtonElement).click());
    expect(nekko.processesStop).toHaveBeenCalledWith(34);
    expect(useStore.getState().pushToast).toHaveBeenCalledWith('success', 'Stopped esbuild.');
  });

  it('lists the browsers agents started, with the chat behind each, and stops one', async () => {
    const onOpenChat = vi.fn();
    render({ onOpenChat });
    const row = section('browsers').querySelector('[data-running-browser="35"]')!;
    expect(row.querySelector('.running-monitor__browser-name')!.textContent).toBe('Chromium (Playwright), headless');
    expect(row.querySelector('.running-monitor__usage')!.textContent).toBe('320 MB · CPU 0.7% · GPU 3%');
    act(() => (row.querySelector('.running-monitor__browser-chat') as HTMLButtonElement).click());
    expect(onOpenChat).toHaveBeenCalledWith('chat-a');
    await act(async () => (row.querySelector('.running-monitor__stop') as HTMLButtonElement).click());
    expect(nekko.processesStop).toHaveBeenCalledWith(35);
  });

  /** An Android build after it ended (#4243): the Gradle and Kotlin daemons under the chat that built. */
  const ANDROID: ProcessesState = {
    at: 0,
    view: { ...PROCESSES.view, groups: [...PROCESSES.view.groups, { owner: { kind: 'chat', sessionId: 'chat-b' }, bytes: 4 * GB, cpu: 0, count: 2, processes: [
      { pid: 52, name: 'java', bytes: 2.3 * GB, cpu: 0, root: false, build: { family: 'android', tool: 'kotlin', label: 'Kotlin compile daemon', stoppable: true }, idleSecs: 21 * 60 },
      { pid: 51, name: 'java', bytes: 1.7 * GB, cpu: 0, root: false, build: { family: 'android', tool: 'gradle', label: 'Gradle daemon 9.8.1', stoppable: true }, idleSecs: 21 * 60, command: 'java org.gradle.launcher.daemon.bootstrap.GradleDaemon 9.8.1' },
    ] }] },
  };

  it('lists build daemons under Builds, by family, with the chat that built and how long each has idled', async () => {
    const onOpenChat = vi.fn();
    useStore.setState({ sessions: [{ id: 'chat-a', title: 'Immersive artifacts' }, { id: 'chat-b', title: 'Phone composer refresh' }] as never });
    render({ onOpenChat, initial: { processes: ANDROID, engine: engine([]), runners: [] } });
    expect(sections()).toEqual(['nekko', 'agents', 'localModels', 'harnesses', 'builds', 'browsers']);
    // The count and the numbers are separate spans: `Builds · 2` then `4.0 GB`.
    expect(summary('builds').textContent).toBe('Builds · 24.0 GB');
    const builds = section('builds');
    expect(builds.querySelector('[data-running-build-family="android"] .running-monitor__family')!.textContent).toBe('Android');
    const gradle = builds.querySelector('[data-running-build="51"]')!;
    expect(gradle.querySelector('.running-monitor__browser-name')!.textContent).toBe('Gradle daemon 9.8.1');
    expect(gradle.querySelector('.running-monitor__usage')!.textContent).toBe('idle 21 min · 1.7 GB');
    act(() => (gradle.querySelector('.running-monitor__browser-chat') as HTMLButtonElement).click());
    expect(onOpenChat).toHaveBeenCalledWith('chat-b');
    await act(async () => (gradle.querySelector('.running-monitor__stop') as HTMLButtonElement).click());
    expect(nekko.processesStop).toHaveBeenCalledWith(51);
    // Under the agent too, by name rather than as `java`.
    expect([...host.querySelectorAll('[data-running-chat="chat-b"] [data-running-line="build"] .running-monitor__name')].map((n) => n.textContent)).toEqual(['Kotlin compile daemon', 'Gradle daemon 9.8.1']);
  });

  it('sets how long an idle build daemon waits before it stops, 15 minutes unless changed', async () => {
    const updateSettings = vi.fn(async () => ({}));
    vi.stubGlobal('nekko', { ...nekko, updateSettings });
    useStore.setState({ settings: {} as never, refreshSettings: vi.fn(async () => {}) as never });
    render({ initial: { processes: ANDROID, engine: engine([]), runners: [] } });
    const select = section('builds').querySelector('[data-build-auto-stop] select') as HTMLSelectElement;
    expect(select.value).toBe('15');
    await act(async () => { select.value = '0'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(updateSettings).toHaveBeenCalledWith({ buildAutoStopMinutes: 0 });
  });

  it('shows owned servers before residency, then adds Unload without duplicating the process', async () => {
    render();
    expect(section('localModels').textContent).toContain('llama-server · 40');
    expect(summary('localModels').textContent).toContain('6.0 GB RAM');
    expect(host.querySelector('[data-local-model-unload]')).toBeNull();
    act(() => root!.unmount());
    render({ initial: { processes: PROCESSES, engine: engine([{ id: 'qwen', loadedOn: 'gpu', gpuLayers: 36, totalLayers: 36 }]), runners: [] } });
    expect(summary('localModels').textContent).toBe('Local models · 16.0 GB RAM · GPU 41%');
    expect(host.querySelectorAll('[data-model-process="40"]')).toHaveLength(1);
    const models = section('localModels');
    expect(models.textContent).toContain('Qwen3 8B');
    expect(models.textContent).toContain('on GPU · 36/36 layers');
    expect(models.textContent).not.toContain('Recent');
    await act(async () => (models.querySelector('[data-local-model-unload="qwen"]') as HTMLButtonElement).click());
    expect(nekko.unloadModel).toHaveBeenCalledWith('nekko-engine', 'qwen');
  });

  it('shows Automations only while one runs, with its chat, and keeps that chat out of Agents', () => {
    const onOpenChat = vi.fn();
    render({ tasks: [TASK], running: new Set(['chat-auto']), onOpenChat, initial: { processes: PROCESSES, engine: engine([]), runners: [RUNNER] } });
    expect(sections()).toEqual(['nekko', 'agents', 'ciRunners', 'localModels', 'automations', 'harnesses', 'browsers']);
    expect(summary('automations').textContent).toBe('Automations · 1200 MB · CPU 1.0%');
    const auto = section('automations');
    expect(auto.textContent).toContain('Nightly tests');
    expect(auto.textContent).not.toContain('test (macos)');
    expect(section('ciRunners').textContent).toContain('test (macos)5 min');
    expect(host.querySelector('[data-running-chat="chat-auto"]')).toBeNull();
    act(() => (auto.querySelector('[data-running-task="task-1"] button') as HTMLButtonElement).click());
    expect(onOpenChat).toHaveBeenCalledWith('chat-auto');
    // A scheduled task that is not running is not shown.
    act(() => root!.unmount());
    render({ tasks: [TASK], running: new Set() });
    expect(sections()).not.toContain('automations');
  });

  it('lists a CI runner VM waiting for a job, and what it holds (it looked like a leftover)', () => {
    const vm = { pid: 57482, name: 'com.apple.Virtualization.VirtualMachine', bytes: 5 * GB, cpu: 1, root: false };
    const service = { ...PROCESSES.view!.service, bytes: PROCESSES.view!.service.bytes + 5 * GB, processes: [...PROCESSES.view!.service.processes, vm, { pid: 57321, name: 'nekko-vm', bytes: 22 * MB, cpu: 0, root: false }] };
    const runner = { ...RUNNER, slots: [{ state: 'ready', job: null, since: 1000 }, { state: 'starting', job: null, since: 1240 }, { state: 'cleaning', job: null, since: 1240 }, { state: 'saving', job: null, since: 1240 }, { state: 'saving', job: null, since: 1240, pausedWhy: ['userBusy'] }] } as unknown as RunnerView;
    render({ initial: { processes: { at: 0, view: { ...PROCESSES.view!, groups: [], service } }, engine: engine([]), runners: [runner] } });
    expect(sections()).toEqual(['nekko', 'ciRunners']);
    expect(host.querySelector('[data-running-quiet]')).toBeNull();
    const rows = [...section('ciRunners').querySelectorAll('[data-running-ci-job]')].map((r) => r.textContent);
    expect(rows).toEqual(['VM ready for a CI job5 min', 'Starting a VM1 min', 'Deleting the VM1 min', 'Preparing a saved VM1 min', 'Saved VM paused: your apps are busy1 min']);
    expect(summary('ciRunners').textContent).toBe('CI runners · 55.0 GB · CPU 1.0%');
    expect(section('ciRunners').textContent).toContain('Virtual machine · 57482');
    expect(section('nekko').textContent).not.toContain('Virtual machine');
  });

  it('keeps runner usage visible and counted once before VM state arrives', () => {
    const processes = structuredClone(PROCESSES);
    const service = processes.view.service;
    service.processes.push({ pid: 42, name: 'nekko-vm', bytes: GB, cpu: 0, root: false });
    service.bytes += GB;
    service.count++;
    render({ initial: { processes, engine: engine([]), runners: [] } });
    expect(summary('nekko').textContent).toBe('Nekko2.2 GB · CPU 0.5%');
    expect(host.querySelector('[data-running-total]')!.textContent).toContain('10.8 GB');
    expect(summary('ciRunners').textContent).toContain('1.0 GB');
    act(() => summary('ciRunners').click());
    expect(summary('ciRunners').getAttribute('aria-expanded')).toBe('true');
    expect(section('ciRunners').textContent).toContain('nekko-vm · 42');
  });

  it('says so when nothing but the app is running', () => {
    render({ initial: { processes: { at: 0, view: { ...PROCESSES.view, groups: [] } }, engine: engine([]), runners: [] } });
    expect(sections()).toEqual(['nekko']);
    expect(host.querySelector('[data-running-quiet]')!.textContent).toBe('No agent work, models or automations running.');
  });

  it('leaves the app and agents out where the host does not report processes', () => {
    render({ initial: { processes: null, engine: engine([{ id: 'qwen' }]), runners: [] } });
    expect(sections()).toEqual(['localModels']);
    expect(host.querySelector('[data-running-total]')).toBeNull();
  });

  it('says Running for its total in the chip\'s panel, where nothing else titles it', () => {
    render({ totalLabel: 'Running' });
    expect(host.querySelector('[data-running-total]')!.textContent).toMatch(/^Running/);
  });
});

describe('Running summary (the title-bar chip)', () => {
  it('sums what the panel shows: total memory, its Agents count and the loaded models', async () => {
    vi.stubGlobal('nekko', {
      ...nekko,
      processesList: vi.fn(async () => PROCESSES),
      engineStatus: vi.fn(async () => ({ running: true, resident: [{ id: 'qwen' }] })),
      listTasks: vi.fn(async () => [TASK]),
      onTasksUpdated: vi.fn(() => () => {}),
    });
    let got: RunningSummary | null = null;
    function Probe() { got = useRunningSummary(); return null; }
    root = createRoot(host);
    await act(async () => { root!.render(<Probe />); });
    await act(async () => {});
    // 1.7 GB window + 440 MB service + every group, as the panel's total.
    const total = 1.7 * GB + 440 * MB + 1.4 * GB + 200 * MB + 6 * GB + 40 * MB + 30 * MB;
    expect(got!.bytes).toBeCloseTo(total, -3);
    // Both chats have processes; the automation's chat is not running a turn, so it counts as an agent.
    expect(got!.agents).toBe(2);
    expect(got!.models).toBe(1);
  });

  it('reads no memory or agents and no models when the host reports neither', async () => {
    vi.stubGlobal('nekko', { ...nekko, processesList: vi.fn(async () => null), engineStatus: vi.fn(async () => null), listTasks: vi.fn(async () => []), onTasksUpdated: vi.fn(() => () => {}) });
    let got: RunningSummary | null = null;
    function Probe() { got = useRunningSummary(); return null; }
    root = createRoot(host);
    await act(async () => { root!.render(<Probe />); });
    await act(async () => {});
    expect(got).toEqual({ bytes: null, agents: 0, models: 0, tokPerMin: 0, heavy: false });
  });
});

describe('Agents with their token use', () => {
  const call = (sessionId: string, tokens: number) => recordCallUsage({ type: 'call_usage', sessionId, inputTokens: 0, cacheReadTokens: tokens, cacheWriteTokens: 0, outputTokens: 0 });
  it('puts each chat\'s tokens per minute on its agent line, fastest first, sub-agents folded in', () => {
    useStore.setState({ sessions: [{ id: 'chat-a', title: 'Immersive artifacts', modelId: 'claude-opus-5-5' }, { id: 'chat-b', title: 'Release build' }, { id: 'kid', title: 'Android half', parentSessionId: 'chat-a' }, { id: 'chat-auto', title: 'Nightly tests run' }] as never });
    call('chat-b', 900_000);
    call('chat-a', 1_200_000);
    call('kid', 1_000_000);
    const onOpenChat = vi.fn();
    render({ onOpenChat });
    expect(sections()).not.toContain('usage');
    // chat-a and chat-auto have programs; chat-b only uses tokens. Memory and rate on one line.
    expect(summary('agents').textContent).toBe('Agents · 31.6 GB · CPU 13% · GPU 3% · 3.1m tok/min');
    act(() => summary('agents').click());
    const rows = [...section('agents').querySelectorAll('[data-running-chat]')];
    expect(rows.map((r) => r.getAttribute('data-running-chat'))).toEqual(['chat-a', 'chat-b', 'chat-auto']);
    expect(rows[0].querySelector('.running-monitor__rate')!.textContent).toBe('2.2m tok/min');
    expect(rows[0].querySelector('.running-monitor__app')!.textContent).toBe('Claude Code · Opus 5.5 · 1 subagent');
    // No bar: the rate is coloured instead. No rate where no tokens flowed.
    expect(host.querySelector('.running-monitor__meter')).toBeNull();
    expect(rows[1].querySelector('.running-monitor__agent')!.getAttribute('title')).toContain('900k tok/min');
    expect(rows[2].querySelector('.running-monitor__rate')).toBeNull();
    // With no programs to open, the line opens the chat.
    act(() => (rows[1].querySelector('.running-monitor__agent') as HTMLButtonElement).click());
    expect(onOpenChat).toHaveBeenCalledWith('chat-b');
    expect(rows[1].querySelector('.running-fold')).toBeNull();
  });
  it('puts an automation\'s rate on its Automations row, not under Agents', () => {
    call('chat-auto', 41_000);
    render({ tasks: [TASK], running: new Set(['chat-auto']) });
    expect(host.querySelector('[data-running-chat="chat-auto"]')).toBeNull();
    expect(section('automations').querySelector('[data-running-task="task-1"] .running-monitor__usage')!.textContent).toBe('200 MB · CPU 1.0% · 41k tok/min');
  });
  it('counts a chat that only uses tokens as an agent in the chip', async () => {
    vi.stubGlobal('nekko', { ...nekko, processesList: vi.fn(async () => PROCESSES), engineStatus: vi.fn(async () => null), listTasks: vi.fn(async () => []), onTasksUpdated: vi.fn(() => () => {}) });
    call('chat-a', 300_000);
    call('chat-b', 200_000);
    let got: RunningSummary | null = null;
    function Probe() { got = useRunningSummary(); return null; }
    root = createRoot(host);
    await act(async () => { root!.render(<Probe />); });
    await act(async () => {});
    expect(got!.agents).toBe(3);
  });
  it('gives the chip the total', async () => {
    vi.stubGlobal('nekko', { ...nekko, processesList: vi.fn(async () => null), engineStatus: vi.fn(async () => null), listTasks: vi.fn(async () => []), onTasksUpdated: vi.fn(() => () => {}) });
    call('chat-a', 300_000);
    call('chat-auto', 200_000);
    let got: RunningSummary | null = null;
    function Probe() { got = useRunningSummary(); return null; }
    root = createRoot(host);
    await act(async () => { root!.render(<Probe />); });
    expect(got!.tokPerMin).toBe(500_000);
    expect(got!.heavy).toBe(false);
  });
});
