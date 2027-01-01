import { describe, expect, it } from 'vitest';
import { appTotal, browserName, buildIdleLabel, chatGroups, formatProcessCpu, formatProcessGpu, processLines, processesTotal, runningBrowsers, runningBuilds, runningHarnesses, type ProcessGroup, type ProcessesView } from './processes.js';

const view: ProcessesView = {
  window: { bytes: 1000, cpu: 1, count: 5 },
  service: { bytes: 400, cpu: 0.5, count: 2, processes: [] },
  groups: [
    { owner: { kind: 'chat', sessionId: 'c1' }, app: 'Claude Code', bytes: 700, cpu: 3, count: 4, processes: [] },
    { owner: { kind: 'model', modelId: 'qwen' }, bytes: 900, cpu: 0, gpu: 40, count: 1, processes: [] },
    { owner: { kind: 'terminal', id: 't1', name: 'PowerShell' }, bytes: 50, cpu: 0, count: 1, processes: [] },
  ],
};

/** A Claude Code chat as Windows reports it: the cmd shim, claude, Nekko's MCP server, shells, a build, Playwright's Chromium. */
const chat: ProcessGroup = {
  owner: { kind: 'chat', sessionId: 'c1' },
  app: 'Claude Code',
  bytes: 0, cpu: 0, count: 0,
  processes: [
    { pid: 31, name: 'claude', bytes: 267, cpu: 0.05, root: false },
    { pid: 36, name: 'chrome', bytes: 200, cpu: 0.4, gpu: 1.5, root: false, browser: 35 },
    { pid: 35, name: 'chrome', bytes: 120, cpu: 0.2, root: false, browser: 35, command: 'C:\\Users\\me\\AppData\\Local\\ms-playwright\\chromium-1200\\chrome-win\\chrome.exe --headless --remote-debugging-pipe' },
    { pid: 34, name: 'esbuild', bytes: 96, cpu: 1.2, root: false, command: 'esbuild.exe --service=0.28.2 --ping' },
    { pid: 37, name: 'Nekko Agent', bytes: 18, cpu: 0, root: false, command: '"Nekko Agent.exe" app-dist/nekko.js mcp' },
    { pid: 32, name: 'bash', bytes: 4, cpu: 0, root: false },
    { pid: 33, name: 'pwsh', bytes: 3, cpu: 0, root: false },
    { pid: 30, name: 'cmd', bytes: 2, cpu: 0, root: true },
  ],
};

describe('processes', () => {
  it('recognizes runner entry points, not shell arguments, browser helpers or unrelated paths', () => {
    const row = (pid: number, name: string, command: string) => ({ pid, name, command, root: false, cpu: 1, bytes: pid });
    const group = { ...chat, processes: [
      row(1, 'node', 'node "C:/Nekko Agent/node_modules/vitest/vitest.mjs" run'),
      row(2, 'python3', 'python3 -m pytest tests'), row(3, 'node', 'node scripts/layout-integration.cjs'),
      row(4, 'node', 'node node_modules/playwright/cli.js test'), row(5, 'cargo', 'cargo test'),
      row(6, 'cmd', 'cmd /c pytest'), row(7, 'node', 'node src/server.js jest'), row(8, 'git', 'git status'),
      row(9, 'node', 'node /work/jest/dev.js'), { ...row(10, 'jest', 'jest'), browser: 10 },
    ] };
    const harnesses = runningHarnesses({ ...view, groups: [group] });
    expect(harnesses.map(h => h.name)).toEqual(['Cargo test', 'Playwright', 'Test harness', 'pytest', 'Vitest']);
    expect(harnesses.every(h => h.owner === chat.owner)).toBe(true);
    expect(processLines(group).filter(l => l.kind === 'harness').map(l => l.pid)).toEqual([5, 4, 3, 2, 1]);
  });
  it('totals the window, the service and every group', () => {
    expect(processesTotal(view)).toEqual({ bytes: 3050, cpu: 4.5, gpu: 40, count: 13 });
    expect(processesTotal({ ...view, window: undefined })).toEqual({ bytes: 2050, cpu: 3.5, gpu: 40, count: 8 });
  });

  it('totals the app itself without agents and models', () => {
    expect(appTotal(view)).toEqual({ bytes: 1450, cpu: 1.5, gpu: 0, count: 8 });
  });

  it('finds a chat\'s group by its id', () => {
    const chats = chatGroups(view);
    expect([...chats.keys()]).toEqual(['c1']);
    expect(chats.get('c1')?.app).toBe('Claude Code');
  });

  it('names a chat\'s processes for what they are, the agent app first', () => {
    const lines = processLines(chat);
    expect(lines.map((l) => l.label)).toEqual(['Claude Code', 'Chromium (Playwright), headless', 'esbuild', 'Nekko MCP server', 'Shells · 2']);
    const [app, browser, build, mcp, shells] = lines;
    expect(app).toMatchObject({ kind: 'app', bytes: 269, count: 2, pid: undefined });
    expect(browser).toMatchObject({ kind: 'browser', bytes: 320, gpu: 1.5, count: 2, pid: 35 });
    expect(build).toMatchObject({ kind: 'process', pid: 34, title: 'esbuild.exe --service=0.28.2 --ping' });
    expect(mcp).toMatchObject({ kind: 'mcp', pid: 37 });
    expect(shells).toMatchObject({ kind: 'shells', bytes: 7, pid: undefined, title: 'bash, pwsh' });
  });

  it('leaves a chat without an agent app one line per process', () => {
    const lines = processLines({ ...chat, app: undefined, processes: [{ pid: 30, name: 'cmd', bytes: 2, cpu: 0, root: true }, { pid: 34, name: 'esbuild', bytes: 96, cpu: 1, root: false }] });
    expect(lines.map((l) => l.label)).toEqual(['esbuild', 'Shells · 1']);
  });

  it('lists the browsers agents started, one per first process', () => {
    const got = runningBrowsers({ ...view, groups: [chat] });
    expect(got).toEqual([{ pid: 35, name: 'Chromium (Playwright), headless', owner: chat.owner, bytes: 320, cpu: expect.closeTo(0.6, 5), gpu: 1.5, count: 2 }]);
  });

  it('names a browser by what it is', () => {
    expect(browserName({ name: 'chrome', command: 'C:/chrome-for-testing/chrome.exe' })).toBe('Chrome for Testing');
    expect(browserName({ name: 'chrome-headless-shell' })).toBe('Chrome, headless');
    expect(browserName({ name: 'msedge', command: 'msedge.exe --headless=new' })).toBe('Edge, headless');
    expect(browserName({ name: 'firefox' })).toBe('Firefox');
    expect(browserName({ name: 'chrome' })).toBe('Chrome');
  });

  /** An Android build after it ended: the Gradle and Kotlin daemons under the chat, and an MSBuild node nobody is named for. */
  const gradle = { family: 'android', tool: 'gradle', label: 'Gradle daemon 9.8.1', stoppable: true };
  const kotlin = { family: 'android', tool: 'kotlin', label: 'Kotlin compile daemon', stoppable: true };
  const msbuild = { family: 'dotnet', tool: 'msbuild', label: 'MSBuild node', stoppable: true };
  const built: ProcessGroup = {
    owner: { kind: 'chat', sessionId: 'c2' }, bytes: 4047, cpu: 0, count: 2,
    processes: [
      { pid: 52, name: 'java', bytes: 2336, cpu: 0, root: false, build: kotlin, idleSecs: 1260 },
      { pid: 51, name: 'java', bytes: 1711, cpu: 0, root: false, build: gradle, idleSecs: 1250, command: 'java org.gradle.launcher.daemon.bootstrap.GradleDaemon 9.8.1' },
    ],
  };

  it('names build daemons for what they are among a chat\'s processes', () => {
    expect(processLines(built).map((l) => [l.label, l.kind, l.pid])).toEqual([['Kotlin compile daemon', 'build', 52], ['Gradle daemon 9.8.1', 'build', 51]]);
  });

  it('lists build daemons by family, largest first, the service\'s too', () => {
    const service = { ...view.service, processes: [{ pid: 70, name: 'MSBuild', bytes: 90, cpu: 0, root: false, build: msbuild, idleSecs: 30 }] };
    const got = runningBuilds({ ...view, service, groups: [chat, built] });
    expect(got.map((f) => [f.family, f.builds.map((b) => b.pid)])).toEqual([['android', [52, 51]], ['dotnet', [70]]]);
    expect(got[0].builds[1]).toEqual({ pid: 51, build: gradle, idleSecs: 1250, owner: built.owner, command: built.processes[1].command, bytes: 1711, cpu: 0, gpu: 0 });
    expect(got[1].builds[0].owner).toBeUndefined();
    expect(runningBuilds(view)).toEqual([]);
  });

  it('says how long a build daemon has idled', () => {
    expect(buildIdleLabel(undefined)).toBe('');
    expect(buildIdleLabel(45)).toBe('in use');
    expect(buildIdleLabel(12 * 60 + 5)).toBe('idle 12 min');
    expect(buildIdleLabel(65 * 60)).toBe('idle 1 h 5 min');
    expect(buildIdleLabel(120 * 60)).toBe('idle 2 h');
  });

  it('writes CPU and GPU the way the monitors do', () => {
    expect(formatProcessCpu(0)).toBe('');
    expect(formatProcessCpu(0.04)).toBe('CPU <0.1%');
    expect(formatProcessCpu(2.345)).toBe('CPU 2.3%');
    expect(formatProcessCpu(42.6)).toBe('CPU 43%');
    expect(formatProcessGpu(undefined)).toBe('');
    expect(formatProcessGpu(0.4)).toBe('GPU <1%');
    expect(formatProcessGpu(41.2)).toBe('GPU 41%');
  });
});
