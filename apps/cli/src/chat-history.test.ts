import { afterEach, describe, expect, it, vi } from 'vitest';
import * as lib from './lib.js';
import { runCli } from './run.js';
import type { ExecutionMode } from '@nekko-agent/shared';

// Exercise the CLI boundary, including the real runChat event and approval lifecycle.
function host({
  latest = false, privacy = true, outcome = 'done', running = true, source = 'local' as 'local' | 'app',
  defaultExecution = 'worktree' as ExecutionMode, allowExecutionChange = true,
} = {}) {
  let incognito = false;
  let executionMode = defaultExecution;
  let listener: (event: { type: string; sessionId: string; message?: string }) => void;
  const client = {
    listSessionSummaries: vi.fn(async () => latest ? [{ id: 'saved' }] : []),
    getSettings: async () => ({
      defaultProviderId: 'local', defaultModelId: 'model', providers: [
        { id: 'local', kind: 'llamacpp' }, { id: 'other', kind: 'ollama' },
        { id: 'paired', kind: 'openai-compat', computerId: 'peer' },
        { id: 'hosted', kind: 'openai-compat', baseUrl: 'http://localhost:1234' },
      ],
    }),
    createSession: vi.fn(async () => ({ id: 'new', mode: 'ask', executionMode })),
    getSession: vi.fn(async (id: string) => ({ id, incognito, mode: 'ask', executionMode, gitIsolation: executionMode === 'worktree' })),
    setSessionOptions: vi.fn(async (_id: string, patch: { incognito?: boolean; mode?: string; executionMode?: ExecutionMode; gitIsolation?: boolean }) => {
      if (patch.incognito && privacy) incognito = true;
      if (patch.executionMode && allowExecutionChange) executionMode = patch.executionMode;
    }),
    engineStatus: async () => ({ running }),
    runtimeStart: vi.fn(async () => ({ kind: 'llamacpp', running: true })),
    ready: async () => {},
    onAgentEvent: (cb: typeof listener) => { listener = cb; return () => {}; },
    sendChat: vi.fn(async ({ sessionId }: { sessionId: string }) => {
      observed.push({ sessionId, incognito });
      if (outcome === 'timeout') return new Promise<void>(() => {});
      listener({ type: outcome, sessionId, message: 'model failed' });
    }),
    abortChat: vi.fn(async () => {}),
    deleteSession: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  const observed: Array<{ sessionId: string; incognito: boolean }> = [];
  vi.spyOn(lib, 'getClient').mockReturnValue(client as unknown as lib.Client);
  // Not whatever app happens to run on the computer testing this.
  vi.spyOn(lib, 'resolveTarget').mockReturnValue({ source });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  return { client, observed };
}

const chat = (...args: string[]) => runCli(['chat', 'test prompt', '--json', ...args]);
afterEach(() => { vi.restoreAllMocks(); });

describe('CLI Model Server chat history', () => {
  it('works in the folder itself only for a new chat that asks to', async () => {
    const { client } = host({ latest: true, defaultExecution: 'sandbox' });
    await chat('--new', '--in-place', '--provider', 'hosted');
    expect(client.setSessionOptions).toHaveBeenCalledWith('new', { executionMode: 'unified', gitIsolation: false });
    expect(client.getSession).toHaveBeenCalledAfter(client.setSessionOptions);
    expect(client.getSession).toHaveBeenCalledBefore(client.sendChat);
    client.setSessionOptions.mockClear();
    await chat('--new', '--provider', 'other');
    await chat('--session', 'saved', '--in-place');
    expect(client.setSessionOptions).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ gitIsolation: false }));
    expect(client.setSessionOptions).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ executionMode: 'unified' }));
  });

  it('does not send the prompt if the host keeps a new in-place chat in Sandbox', async () => {
    const { client } = host({ defaultExecution: 'sandbox', allowExecutionChange: false });
    await expect(chat('--new', '--in-place', '--provider', 'hosted')).rejects.toThrow(/--in-place.*No prompt was sent/);
    expect(client.sendChat).not.toHaveBeenCalled();
  });

  it.each([[], ['--new'], ['--new', '--provider', 'paired'], ['--provider', 'other']].map(args => ({ args })))('holds only the new turn in memory: $args', async ({ args }) => {
    const { client, observed } = host({ latest: args.includes('--new') });
    await chat(...args);
    expect(observed).toEqual([{ sessionId: 'new', incognito: true }]);
    expect(client.deleteSession).toHaveBeenCalledExactlyOnceWith('new');
    expect(client.deleteSession).toHaveBeenCalledAfter(client.sendChat);
    expect(client.close).toHaveBeenCalledAfter(client.deleteSession);
  });

  it.each([['--session', 'saved'], []].map(args => ({ args })))('never converts or deletes a resumed session: $args', async ({ args }) => {
    const { client, observed } = host({ latest: true });
    await chat(...args);
    expect(observed).toEqual([{ sessionId: 'saved', incognito: false }]);
    expect(client.createSession).not.toHaveBeenCalled();
    expect(client.deleteSession).not.toHaveBeenCalled();
    expect(client.setSessionOptions).toHaveBeenLastCalledWith('saved', { mode: 'ask' });
  });

  it('keeps a hosted chat even when its proxy listens locally', async () => {
    const { client, observed } = host();
    await chat('--new', '--provider', 'hosted');
    expect(observed).toEqual([{ sessionId: 'new', incognito: false }]);
    expect(client.deleteSession).not.toHaveBeenCalled();
  });

  it.each([
    ['starts the model server its own engine leaves off', { running: false }, [], 1],
    ['leaves a running model server alone', { running: true }, [], 0],
    ['leaves the app to start its own', { running: false, source: 'app' as const }, [], 0],
    ['starts nothing for a provider that is not the built-in engine', { running: false }, ['--provider', 'hosted'], 0],
  ])('%s', async (_name, over, args, starts) => {
    const { client } = host(over);
    await chat('--new', ...args);
    expect(client.runtimeStart).toHaveBeenCalledTimes(starts);
    if (starts) expect(client.runtimeStart).toHaveBeenCalledBefore(client.sendChat);
  });

  it('does not send if the host ignores Incognito', async () => {
    const { client } = host({ privacy: false });
    await expect(chat()).rejects.toThrow('No prompt was sent');
    expect(client.sendChat).not.toHaveBeenCalled();
    expect(client.deleteSession).toHaveBeenCalledWith('new');
  });

  it('restores the original approval policy and warns if the server cannot remove the shell', async () => {
    const { client } = host();
    client.deleteSession.mockRejectedValueOnce(new Error('disconnected'));
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    await chat('--new', '--approve', 'yolo');
    expect(client.setSessionOptions).toHaveBeenLastCalledWith('new', { mode: 'ask' });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not remove temporary chat new'));
    expect(client.close).toHaveBeenCalled();
  });

  it.each(['error', 'timeout'])('cleans up on %s', async (outcome) => {
    const { client } = host({ outcome });
    await expect(chat('--timeout', '0.01')).rejects.toThrow(outcome === 'error' ? 'model failed' : 'timed out');
    expect(client.deleteSession).toHaveBeenCalledWith('new');
    if (outcome === 'timeout') expect(client.abortChat).toHaveBeenCalledWith('new');
  });
});
