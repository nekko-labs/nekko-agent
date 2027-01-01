import './wall-polish-chrome';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../src/renderer/store';
import { CommandCenterView } from '../src/renderer/views/CommandCenterView';
import { DEFAULT_WALL_STATE } from '../src/renderer/commandWall';
import * as Running from '../src/renderer/components/RunningMonitor';
import '../src/renderer/styles.css';

// Synthetic records only. This fixture never connects to a host, daemon or engine.
// The case behind #4008: a Claude Code chat whose script started esbuild (688 MB),
// a local model loaded, a nightly automation running, and a simulator booted.
const MB = 1024 ** 2;
const GB = 1024 ** 3;
const now = Date.now();
const provider = { id: 'nekko-engine', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:11500/v1', enabled: true, label: 'Nekko Agent engine', auth: 'none' };
const chat = (over: Record<string, unknown>) => ({ prUrls: [], archived: false, pinned: false, messageCount: 4, exchangeCount: 2, ...over });
const sessions = [
  chat({ id: 'chat-a', title: 'Immersive artifacts', createdAt: now - 3_600_000, updatedAt: now - 60_000, providerId: 'claude-code', modelId: 'opus', messageCount: 12, exchangeCount: 6 }),
  chat({ id: 'chat-b', title: 'Fix the login redirect', createdAt: now - 7_200_000, updatedAt: now - 120_000, providerId: 'codex', modelId: 'gpt', messageCount: 8, exchangeCount: 4 }),
  chat({ id: 'chat-auto', title: 'Nightly tests', createdAt: now - 600_000, updatedAt: now - 30_000, providerId: 'nekko-engine', modelId: 'qwen3-8b-q4', messageCount: 2, exchangeCount: 1 }),
];
const processes = (quiet: boolean) => ({
  at: now,
  view: {
    window: { bytes: 1.7 * GB, cpu: 0.6, gpu: 13.2, count: 5 },
    service: { bytes: 745 * MB, cpu: 3.2, count: 6, processes: [
      { pid: 20, name: 'nekkod', bytes: 380 * MB, cpu: 0.2, root: false },
      { pid: 21, name: 'git', bytes: 157 * MB, cpu: 3, root: false },
      { pid: 22, name: 'git', bytes: 157 * MB, cpu: 0, root: false },
      { pid: 23, name: 'nvidia-smi', bytes: 32 * MB, cpu: 0, root: false },
      { pid: 24, name: 'node', bytes: 17 * MB, cpu: 0, root: false },
      { pid: 25, name: 'hypergate', bytes: 2 * MB, cpu: 0, root: false },
    ] },
    groups: quiet ? [] : [
      { owner: { kind: 'model', modelId: 'test-model' }, bytes: 2 * GB, cpu: 1, count: 1, processes: [{ pid: 41, name: 'bloomery-serve', bytes: 2 * GB, cpu: 1, root: true }] },
      { owner: { kind: 'chat', sessionId: 'chat-a' }, app: 'Claude Code', bytes: 1.46 * GB, cpu: 12.2, gpu: 2.4, count: 10, processes: [
        { pid: 34, name: 'esbuild', bytes: 688 * MB, cpu: 8.9, command: 'esbuild.exe --service=0.28.2 --ping', root: false },
        { pid: 31, name: 'claude', bytes: 267 * MB, cpu: 1.8, command: 'claude -p --input-format stream-json --output-format stream-json', root: false },
        { pid: 36, name: 'chrome', bytes: 214 * MB, cpu: 0.6, gpu: 2.4, root: false, browser: 35, command: 'chrome.exe --type=renderer' },
        { pid: 35, name: 'chrome', bytes: 126 * MB, cpu: 0.2, root: false, browser: 35, command: 'C:\\Users\\me\\AppData\\Local\\ms-playwright\\chromium-1200\\chrome-win\\chrome.exe --headless --remote-debugging-pipe' },
        { pid: 33, name: 'node', bytes: 88 * MB, cpu: 0.7, command: 'node scripts/layout-evidence-integration.cjs', root: false },
        { pid: 37, name: 'Nekko Agent', bytes: 18 * MB, cpu: 0, command: '"Nekko Agent.exe" apps/cli/app-dist/nekko.js mcp', root: false },
        { pid: 32, name: 'bash', bytes: 9 * MB, cpu: 0, root: false },
        { pid: 38, name: 'bash', bytes: 6 * MB, cpu: 0, root: false },
        { pid: 39, name: 'pwsh', bytes: 31 * MB, cpu: 0, root: false },
        { pid: 30, name: 'cmd', bytes: 4 * MB, cpu: 0, root: true },
      ] },
      { owner: { kind: 'chat', sessionId: 'chat-b' }, app: 'Codex', bytes: 412 * MB + 4047 * MB, cpu: 2.1, count: 4, processes: [
        // An Android build's daemons, left after the build (#4243).
        { pid: 52, name: 'java', bytes: 2336 * MB, cpu: 0, root: false, build: { family: 'android', tool: 'kotlin', label: 'Kotlin compile daemon', stoppable: true }, idleSecs: 21 * 60, command: 'java -Xmx3g org.jetbrains.kotlin.daemon.KotlinCompileDaemon' },
        { pid: 51, name: 'java', bytes: 1711 * MB, cpu: 0, root: false, build: { family: 'android', tool: 'gradle', label: 'Gradle daemon 9.8.1', stoppable: true }, idleSecs: 21 * 60, command: 'java -Xmx3g org.gradle.launcher.daemon.bootstrap.GradleDaemon 9.8.1' },
        { pid: 61, name: 'vite', bytes: 240 * MB, cpu: 1.6, command: 'node node_modules/.bin/vite --port 5173', root: false },
        { pid: 60, name: 'codex', bytes: 172 * MB, cpu: 0.5, root: true },
      ] },
      { owner: { kind: 'chat', sessionId: 'chat-auto' }, bytes: 210 * MB, cpu: 3.2, count: 1, processes: [{ pid: 70, name: 'pytest', bytes: 210 * MB, cpu: 3.2, root: false }] },
      { owner: { kind: 'model', modelId: 'qwen3-8b-q4' }, bytes: 5.6 * GB, cpu: 0.4, gpu: 38, count: 1, processes: [{ pid: 40, name: 'llama-server', bytes: 5.6 * GB, cpu: 0.4, gpu: 38, root: true }] },
      { owner: { kind: 'terminal', id: 't1', name: 'PowerShell' }, bytes: 42 * MB, cpu: 0, count: 2, processes: [] },
      { owner: { kind: 'connector', id: 'fs', name: 'Filesystem' }, bytes: 31 * MB, cpu: 0, count: 1, processes: [] },
    ],
  },
});
let quiet = false;
let stopped: number[] = [];
const resident = () => quiet ? [] : [{ id: 'qwen3-8b-q4', sizeBytes: 5 * GB, vramBytes: 5.6 * GB, contextLength: 32768, gpuLayers: 36, totalLayers: 36, loadedOn: 'gpu', lastUsedAt: now - 300_000, startedAt: now - 900_000 }];
const bridge: any = {
  processesList: async () => { const p = processes(quiet); for (const g of p.view.groups) g.processes = g.processes.filter((r: any) => !stopped.includes(r.pid)); return p; },
  processesStop: async (pid: number) => { stopped.push(pid); return { ok: true, stopped: 1 }; },
  engineStatus: async () => ({ install: { binPath: '/fixture/llama-server', available: [] }, running: true, resident: resident(), loading: [], log: [], port: 11500, settings: { maxLoaded: 2 } }),
  engineModels: async () => [{ id: 'qwen3-8b-q4', name: 'Qwen3 8B Q4_K_M', path: '/fixture/qwen3-8b.gguf', format: 'gguf', sizeBytes: 5 * GB, modality: 'chat' }],
  unloadModel: async () => ({ ok: true }),
  simulatorsState: async () => ({ sampledAt: now, devices: quiet ? [] : [{ id: 'A205885C', kind: 'ios', name: 'Nekko-1314-iPad', model: 'iPad Pro 13-inch', os: 'iOS 27.2', cpuPct: 41.2, upSecs: 2 * 3600, processes: 274, canOpen: true, lastUse: { sessionId: 'chat-b', at: now - 2 * 60_000, title: 'Fix the login redirect' } }] }),
  listSessionSummaries: async () => sessions, listTerminals: async () => [], runningSessions: async () => quiet ? [] : ['chat-a', 'chat-b', 'chat-auto'], pendingInput: async () => ({}),
  listTasks: async () => [{ id: 'task-1', title: 'Nightly tests', kind: 'recurring', status: 'active', lastSessionId: 'chat-auto', runCount: 12, createdAt: now - 86_400_000, nextRunAt: now + 86_000_000 }],
  getGitStatus: async () => ({}),
  listRunners: async () => { throw new Error('unknown channel: runner:list'); },
  getSystemStats: async () => ({ cpuPct: 31, memUsedMB: 22432, memTotalMB: 32768 }),
  getGpuStats: async () => ({ totalMB: 16384, usedMB: 7100, devices: [{ name: 'Fixture RTX 4080', utilizationPct: 22, totalMB: 16384, usedMB: 7100 }] }),
  getUsageSummary: async () => null, listModels: async () => [], getAppInfo: async () => ({ version: '0.0.0-fixture', platform: 'win32' }), getUpdateInfo: async () => null,
  updateSettings: async (patch: any) => ({ ...useStore.getState().settings, ...patch }),
};
Object.assign(window, { nekko: new Proxy(bridge, { get(target, key: string) { if (key in target) return target[key]; if (key.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });

function Fixture() {
  const [epoch, setEpoch] = useState(0);
  const reset = (opts: { quiet?: boolean } = {}) => {
    quiet = !!opts.quiet;
    stopped = [];
    localStorage.clear();
    // Which Running lines are open is also held in memory (a base revision has no such state).
    (Running as { resetRunningOpen?: () => void }).resetRunningOpen?.();
    // Both the old and the new keys: a base revision reads its own monitors, this one migrates them to Running.
    const dock = { ...DEFAULT_WALL_STATE.dock, show: true, simpleShow: true, side: 'right', monitorOrder: ['running', 'localModels', 'automations', 'hardware', 'utilization', 'budget'], monitors: { running: true, localModels: true, automations: true, hardware: true, utilization: false, budget: false } };
    useStore.setState({ view: 'command', providers: [provider], models: [], activeProviderId: null, sessions, terminals: [], workspaces: [], activeWorkspaceId: null, activeSessionId: null, activeProjectId: null, settings: { providers: [provider], workspaceFolders: [], workspaces: [], monitors: { cpu: true, memory: true, gpu: true, vram: true }, theme: 'dark', experimental: {}, agent: {}, ui: {}, favoriteModels: [], commandWall: { ...DEFAULT_WALL_STATE, zonesIntro: true, root: null, hero: null, autoAdd: false, watermark: Date.now(), dock } }, activeSkillsBySession: {}, prsBySession: {}, installedSkillDefs: [], contextPanelOpen: false } as any);
    setEpoch((e) => e + 1);
  };
  Object.assign(window, { integration: { reset, state: () => useStore.getState(), stopped: () => stopped } });
  React.useEffect(reset, []);
  return <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }} className="bg-paper" key={epoch}>
    <main style={{ flex: 1, minHeight: 0 }}><CommandCenterView /></main>
  </div>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
