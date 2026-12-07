import { describe, expect, it } from 'vitest';
import { appTotal, browserName, chatGroups, formatProcessCpu, formatProcessGpu, processLines, processesTotal, runningBrowsers, type ProcessGroup, type ProcessesView } from './processes.js';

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

  it('writes CPU and GPU the way the monitors do', () => {
    expect(formatProcessCpu(0)).toBe('');
    expect(formatProcessCpu(0.04)).toBe('<0.1%');
    expect(formatProcessCpu(2.345)).toBe('2.3%');
    expect(formatProcessCpu(42.6)).toBe('43%');
    expect(formatProcessGpu(undefined)).toBe('');
    expect(formatProcessGpu(0.4)).toBe('GPU <1%');
    expect(formatProcessGpu(41.2)).toBe('GPU 41%');
  });
});
