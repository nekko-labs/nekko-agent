import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { approvalPolicy, getClient, postWithoutTimeout, runChat, TransportError, type Client } from './lib.js';
import { CliError, EXIT_CODES, exitCodeForError, parseFlags, runCli } from './run.js';
import { normalizeInstallTarget } from '@nekko-agent/shared';

function fakeClient(events: any[] = [], mode: 'ask' | 'guardrails' | 'yolo' = 'ask') {
  let listener: ((event: any) => void) | undefined;
  const approvals: boolean[] = [];
  const modes: Array<string | undefined> = [];
  const client = {
    ready: async () => {},
    getSession: async () => ({ mode }),
    setSessionOptions: async (_id: string, patch: { mode?: string }) => { modes.push(patch.mode); },
    onAgentEvent: (cb: (event: any) => void) => {
      listener = cb;
      return () => { listener = undefined; };
    },
    sendChat: async () => {
      for (const event of events) queueMicrotask(() => listener?.(event));
    },
    approveTool: async (_session: string, _id: string, approved: boolean) => { approvals.push(approved); },
    abortChat: async () => {},
  } as unknown as Client;
  return { client, approvals, modes };
}

describe('CLI identity and compatibility', () => {
  it('publishes under nekko-agent with canonical and legacy executable aliases', () => {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(manifest.name).toBe('nekko-agent');
    expect(manifest.repository.url).toBe('git+https://github.com/nekko-labs/nekko-agent.git');
    expect(manifest.bin).toEqual({
      'nekko-agent': 'dist/index.js',
    });
  });

  it.each([{ argv: [] }, { argv: ['--help'] }, { argv: ['help'] }])('leads help with Nekko Agent for $argv', async ({ argv }) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await runCli(argv);
      const help = String(log.mock.calls[0][0]);
      expect(help).toMatch(/^Nekko Agent CLI \(nekko-agent /);
      expect(help).toContain('nekko-agent status|sessions|watch');
      expect(help).toContain('NEKKO_URL');
      expect(help).toContain('NEKKO_TOKEN');
      expect(help).toContain('NEKKO_DATA_DIR');
    } finally {
      log.mockRestore();
    }
  });

  it('keeps workflow as an alias of scheduled-task', async () => {
    await expect(runCli(['workflow', 'invalid', '--url', 'http://127.0.0.1:1'])).rejects.toMatchObject({
      message: expect.stringContaining('Usage: nekko-agent scheduled-task'),
      exitCode: EXIT_CODES.usage,
    });
  });

  it.each(['workspace', 'tasks', 'scheduled-task', 'train'])('uses canonical %s usage without changing exit codes', async (command) => {
    await expect(runCli([command, 'invalid', '--url', 'http://127.0.0.1:1'])).rejects.toMatchObject({
      message: expect.stringContaining(`Usage: nekko-agent ${command}`),
      exitCode: EXIT_CODES.usage,
    });
  });

  it('shows the canonical skill target in usage and normalizes unknown values', async () => {
    await expect(runCli(['skills', 'install', '--url', 'http://127.0.0.1:1'])).rejects.toMatchObject({
      message: 'Usage: nekko-agent skills install <id> [--target nekko-agent|claude|codex]',
      exitCode: EXIT_CODES.usage,
    });
    expect(normalizeInstallTarget('claude')).toBe('claude');
    expect(normalizeInstallTarget('bogus')).toBe('nekko-agent');
  });
});

describe('CLI policy and flag parsing', () => {
  it('parses flags without consuming positional prompts', () => {
    expect(parseFlags(['chat', 'hello world', '--approve', 'guardrails', '--json'])).toEqual({
      _: ['chat', 'hello world'],
      flags: { approve: 'guardrails', json: true },
    });
  });

  it('defaults approval to guardrails and validates explicit modes', () => {
    expect(approvalPolicy(undefined)).toBe('guardrails');
    expect(approvalPolicy('yolo')).toBe('yolo');
    expect(() => approvalPolicy('unsafe')).toThrow();
  });

  it('records blocked approvals and emits typed events without approving them', async () => {
    const events: any[] = [];
    const { client, approvals, modes } = fakeClient([
      { type: 'tool_call', sessionId: 's', call: { id: 'c', name: 'run', input: { command: 'rm -rf x' } } },
      { type: 'tool_approval_required', sessionId: 's', call: { id: 'c', name: 'run', input: { command: 'rm -rf x' } }, reason: 'destructive', severity: 'high' },
      { type: 'tool_result', sessionId: 's', result: { toolCallId: 'c', output: 'blocked', isError: true } },
      { type: 'text', sessionId: 's', delta: 'done' },
      { type: 'done', sessionId: 's', messageId: 'm' },
    ]);
    const result = await runChat(client, { sessionId: 's', providerId: 'p', modelId: 'm', text: 'x', onEvent: (event) => events.push(event) });
    expect(result.text).toBe('done');
    expect(result.blocked[0]).toMatchObject({ command: 'rm -rf x', severity: 'high', ruleLabels: ['destructive'] });
    expect(approvals).toEqual([false]);
    expect(events.map((e) => e.type)).toEqual(['tool_call', 'blocked', 'tool_result', 'text', 'done']);
    expect(result.toolCalls[0]).toMatchObject({ name: 'run', ok: false, error: 'blocked' });
    expect(EXIT_CODES.blocked).toBe(4);
    expect(modes).toEqual(['guardrails', 'ask']);
  });

  it('approves tool calls in explicit yolo mode', async () => {
    const { client, approvals } = fakeClient([
      { type: 'tool_approval_required', sessionId: 's', call: { id: 'c', name: 'run', input: {} }, reason: 'ask', severity: 'low' },
      { type: 'done', sessionId: 's', messageId: 'm' },
    ]);
    await runChat(client, { sessionId: 's', providerId: 'p', modelId: 'm', text: 'x', approve: 'yolo' });
    expect(approvals).toEqual([true]);
  });

  it('rejects ask mode when stdin is not a TTY', async () => {
    const { client, modes } = fakeClient([
      { type: 'tool_approval_required', sessionId: 's', call: { id: 'c', name: 'run', input: {} }, reason: 'ask', severity: 'low' },
    ]);
    await expect(runChat(client, { sessionId: 's', providerId: 'p', modelId: 'm', text: 'x', approve: 'ask' }))
      .rejects.toThrow('requires an interactive TTY');
    expect(modes).toEqual(['ask', 'ask']);
  });

  it('maps timeout failures to the timeout exit code', () => {
    expect(exitCodeForError('Chat timed out after 2 seconds')).toBe(EXIT_CODES.timeout);
  });

  it('times out in seconds and restores the session mode', async () => {
    const { client, modes } = fakeClient([]);
    await expect(runChat(client, {
      sessionId: 's',
      providerId: 'p',
      modelId: 'm',
      text: 'x',
      timeoutMs: 10,
    })).rejects.toThrow('Chat timed out after 0.01 seconds');
    expect(modes).toEqual(['guardrails', 'ask']);
    expect(exitCodeForError('Chat timed out after 0.01 seconds')).toBe(EXIT_CODES.timeout);
  });

  it('maps a lost connection to the unreachable exit code', () => {
    expect(exitCodeForError('Lost the connection to Nekko Agent at http://127.0.0.1:1: socket hang up')).toBe(EXIT_CODES.unreachable);
  });

  it('returns usage exit code for an unknown command', async () => {
    await expect(runCli(['not-a-command'])).rejects.toEqual(expect.objectContaining({
      exitCode: EXIT_CODES.usage,
    }));
    expect(new CliError('bad', EXIT_CODES.usage).exitCode).toBe(2);
  });
});

/** A chat whose turn the test drives: events arrive only when `emit` is called. */
function liveClient(opts: { mode?: string; send?: () => Promise<unknown> } = {}) {
  let listener: ((event: any) => void) | undefined;
  const modes: Array<string | undefined> = [];
  const approvals: boolean[] = [];
  const aborts: string[] = [];
  const client = {
    ready: async () => {},
    getSession: async () => ({ id: 's', mode: opts.mode ?? 'yolo' }),
    setSessionOptions: async (_id: string, patch: { mode?: string }) => { modes.push(patch.mode); },
    onAgentEvent: (cb: (event: any) => void) => {
      listener = cb;
      return () => { listener = undefined; };
    },
    sendChat: opts.send ?? (() => new Promise(() => {})),
    approveTool: async (_session: string, _id: string, approved: boolean) => { approvals.push(approved); },
    abortChat: async (id: string) => { aborts.push(id); },
  } as unknown as Client;
  const emit = (event: any) => listener?.({ sessionId: 's', ...event });
  return { client, modes, approvals, aborts, emit, listening: () => listener !== undefined };
}

const chat = { sessionId: 's', providerId: 'p', modelId: 'm', text: 'x' } as const;

describe('approval mode while a turn may still run (#4770)', () => {
  it('keeps guardrails after a lost connection until the turn reports its end', async () => {
    const { client, modes, aborts, emit, listening } = liveClient({
      mode: 'yolo',
      send: () => Promise.reject(new TransportError('fetch failed')),
    });
    await expect(runChat(client, { ...chat, approve: 'guardrails' })).rejects.toThrow('fetch failed');
    // The turn may still be running: it is stopped, and the chat stays in guardrails.
    expect(modes).toEqual(['guardrails']);
    expect(aborts).toEqual(['s']);
    expect(listening()).toBe(true);
    emit({ type: 'done', messageId: 'm' });
    await vi.waitFor(() => expect(modes).toEqual(['guardrails', 'yolo']));
    expect(listening()).toBe(false);
  });

  it('denies what a stopped turn asks about while nobody is waiting on it', async () => {
    const { client, approvals, emit } = liveClient({ send: () => Promise.reject(new TransportError('fetch failed')) });
    await expect(runChat(client, { ...chat, approve: 'guardrails' })).rejects.toThrow();
    emit({ type: 'tool_approval_required', call: { id: 'c', name: 'run', input: { command: 'rm -rf x' } }, reason: 'ask', severity: 'high' });
    expect(approvals).toEqual([false]);
  });

  it('restores at once when the server answered the send with a refusal', async () => {
    const { client, modes } = liveClient({ send: () => Promise.reject(new Error('Model is not loaded')) });
    await expect(runChat(client, { ...chat, approve: 'guardrails' })).rejects.toThrow('Model is not loaded');
    expect(modes).toEqual(['guardrails', 'yolo']);
  });

  it('stops a turn that outlives its timeout and restores only when it has ended', async () => {
    let answer!: () => void;
    const { client, modes, aborts } = liveClient({ send: () => new Promise<void>((r) => { answer = r; }) });
    await expect(runChat(client, { ...chat, approve: 'guardrails', timeoutMs: 10 })).rejects.toThrow('Chat timed out');
    expect(aborts).toEqual(['s']);
    expect(modes).toEqual(['guardrails']);
    answer(); // chat:send answers once the stopped chain is done
    await vi.waitFor(() => expect(modes).toEqual(['guardrails', 'yolo']));
  });

  it('waits for chat:send after a turn error, without stopping anything', async () => {
    let answer!: () => void;
    const { client, modes, aborts, emit } = liveClient({ send: () => new Promise<void>((r) => { answer = r; }) });
    const run = runChat(client, { ...chat, approve: 'guardrails' });
    await vi.waitFor(() => expect(modes).toEqual(['guardrails']));
    emit({ type: 'error', message: 'provider hiccup' });
    await expect(run).rejects.toThrow('provider hiccup');
    // An error may be retried in the same chain: the mode stays until the chain is done.
    expect(modes).toEqual(['guardrails']);
    expect(aborts).toEqual([]);
    answer();
    await vi.waitFor(() => expect(modes).toEqual(['guardrails', 'yolo']));
  });

  it('stops the turn when the caller cancels', async () => {
    const { client, aborts } = liveClient();
    const controller = new AbortController();
    const run = runChat(client, { ...chat, signal: controller.signal });
    await new Promise((r) => setTimeout(r, 5));
    controller.abort(new Error('Cancelled'));
    await expect(run).rejects.toThrow('Cancelled');
    expect(aborts).toEqual(['s']);
  });

  it('never hands back the old mode when restoreMode is off', async () => {
    const { client, modes, emit } = liveClient({ mode: 'yolo' });
    const run = runChat(client, { ...chat, approve: 'guardrails', restoreMode: false });
    await vi.waitFor(() => expect(modes).toEqual(['guardrails']));
    emit({ type: 'done', messageId: 'm' });
    await run;
    expect(modes).toEqual(['guardrails']);
  });
});

describe('chat:send has no client-side timeout (#4769)', () => {
  let server: Server | undefined;
  afterEach(async () => {
    vi.restoreAllMocks();
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
  });

  const listen = async (handler: (req: IncomingMessage, body: string, res: import('node:http').ServerResponse) => void) => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => handler(req, body, res));
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  };

  it('posts chat:send outside fetch and waits for a late answer', async () => {
    const seen: Array<{ url?: string; auth?: string; body: string }> = [];
    const url = await listen((req, body, res) => {
      seen.push({ url: req.url, auth: req.headers.authorization, body });
      // Headers come late, as they do when the turn takes a while.
      setTimeout(() => res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}'), 300);
    });
    // fetch (undici) is what gives up after 300 s; chat:send must not use it.
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    const client = getClient({ url, token: 'tok' });
    await expect(client.sendChat({ sessionId: 's', providerId: 'p', modelId: 'm', text: 'hi' } as any)).resolves.toEqual({ ok: true });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(seen).toEqual([{ url: '/api/chat:send', auth: 'Bearer tok', body: JSON.stringify({ args: [{ sessionId: 's', providerId: 'p', modelId: 'm', text: 'hi' }] }) }]);
  });

  it('keeps the server error message for a refused send', async () => {
    const url = await listen((_req, _body, res) => res.writeHead(400).end(JSON.stringify({ error: 'Model is not loaded' })));
    const client = getClient({ url });
    await expect(client.sendChat({ sessionId: 's' } as any)).rejects.toThrow('Model is not loaded');
  });

  it('reports a dropped connection as a transport failure', async () => {
    const url = await listen((req) => req.socket.destroy());
    await expect(postWithoutTimeout(`${url}/api/chat:send`, {}, '{}')).rejects.toBeInstanceOf(TransportError);
  });
});
