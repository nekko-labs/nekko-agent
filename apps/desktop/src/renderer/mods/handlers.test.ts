// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '../store.js';
import { modHandlers, resetPluginLimits } from './handlers.js';

const ask = vi.hoisted(() => ({ answer: true, calls: [] as unknown[] }));
vi.mock('./PluginAsk.js', () => ({ askForPlugin: async (o: unknown) => { ask.calls.push(o); return ask.answer; } }));

const h = modHandlers({ id: 'com.example.gpu', name: 'GPU kit' });
const nekko: Record<string, ReturnType<typeof vi.fn>> = {};

beforeEach(() => {
  localStorage.clear();
  resetPluginLimits();
  ask.answer = true;
  ask.calls = [];
  useStore.setState({ refreshSessions: vi.fn(async () => {}) } as never);
  for (const k of Object.keys(nekko)) delete nekko[k];
  (window as unknown as { nekko: unknown }).nekko = new Proxy(nekko, { get: (t, k: string) => (t[k] ??= vi.fn(async () => null)) });
});

describe('mod bridge handlers', () => {
  it("keeps each plugin's storage to itself and small", async () => {
    await h['storage.set']({ key: 'last', value: { n: 1 } });
    expect(localStorage.getItem('nekko.mod:com.example.gpu:last')).toBe('{"n":1}');
    expect(await h['storage.get']({ key: 'last' })).toEqual({ n: 1 });
    expect(() => h['storage.set']({ key: '../x', value: 1 })).toThrow();
    expect(() => h['storage.set']({ key: 'big', value: 'x'.repeat(70_000) })).toThrow();
    await h['storage.set']({ key: 'last', value: null });
    expect(await h['storage.get']({ key: 'last' })).toBeNull();
  });

  it("never reaches the storage of a plugin whose id extends this one's (#4337)", async () => {
    const parent = modHandlers({ id: 'com.example', name: 'Parent' });
    await h['storage.set']({ key: 'token', value: 'mine' });
    expect(await parent['storage.get']({ key: 'gpu.token' })).toBeNull();
    await parent['storage.set']({ key: 'gpu.token', value: 'theirs' });
    expect(await h['storage.get']({ key: 'token' })).toBe('mine');
  });

  it('caps all of one plugin\'s storage together', async () => {
    for (let i = 0; i < 17; i++) await h['storage.set']({ key: `k${i}`, value: 'x'.repeat(60_000) });
    expect(() => h['storage.set']({ key: 'k17', value: 'x'.repeat(60_000) })).toThrow(/too large/);
  });

  it('opens only views the registry has', () => {
    const setView = vi.fn();
    useStore.setState({ setView } as never);
    h['view.open']({ view: 'models' });
    expect(setView).toHaveBeenCalledWith('models');
    expect(() => h['view.open']({ view: 'nowhere' })).toThrow();
  });

  it("gives a picked file's name and text, never its path", async () => {
    nekko.openFilesDialog = vi.fn(async () => ['/Users/someone/private/notes.txt']);
    nekko.readFile = vi.fn(async () => ({ content: 'hello', truncated: false, binary: false }));
    expect(await h['files.pick'](undefined)).toEqual({ name: 'notes.txt', text: 'hello', truncated: false });
    expect(ask.calls[0]).toMatchObject({ plugin: 'GPU kit', title: 'GPU kit wants to open a file' });
  });

  it("opens no dialog unless the person says yes on Nekko's sheet", async () => {
    ask.answer = false;
    nekko.openFilesDialog = vi.fn(async () => ['/x.txt']);
    await expect(h['files.pick'](undefined)).rejects.toThrow(/said no/);
    expect(nekko.openFilesDialog).not.toHaveBeenCalled();
    await expect(h['files.save']({ name: 'x.txt', text: 'hi' })).rejects.toThrow(/said no/);
  });

  it('saves only plain kinds of file', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} });
    for (const [asked, saved] of [['notes.md', 'notes.md'], ['run.command', 'run.command.txt'], ['.zshrc', 'download.txt'], ['a/b.txt', 'download.txt']]) {
      await h['files.save']({ name: asked, text: 'hi' });
      expect((click.mock.contexts.at(-1) as HTMLAnchorElement).download, asked).toBe(saved);
    }
    click.mockRestore();
  });

  it("writes only to chats that ask before running tools, and never to incognito ones", async () => {
    useStore.setState({ settings: { defaultChatMode: 'guardrails' }, activeProviderId: 'p', activeModelId: 'm' } as never);
    nekko.getSession = vi.fn(async (id: string) => ({ id, providerId: 'p', modelId: 'm', mode: id === 'free' ? 'yolo' : undefined, incognito: id === 'secret', messages: [] }));
    await h['chats.send']({ id: 'ok', text: 'hi' });
    expect(nekko.sendChat).toHaveBeenCalledTimes(1);
    await expect(h['chats.send']({ id: 'free', text: 'hi' })).rejects.toThrow(/without asking/);
    await expect(h['chats.send']({ id: 'secret', text: 'hi' })).rejects.toThrow(/no such chat/);
    await expect(h['chats.stop']({ id: 'secret' })).rejects.toThrow(/no such chat/);
    expect(nekko.sendChat).toHaveBeenCalledTimes(1);
  });

  it('starts chats that ask when it matters, even when new chats run tools unasked', async () => {
    useStore.setState({ settings: { defaultChatMode: 'yolo' }, activeProviderId: 'p', activeModelId: 'm' } as never);
    let mode: string | undefined;
    nekko.createSession = vi.fn(async () => ({ id: 'n', messages: [] }));
    nekko.setSessionOptions = vi.fn(async (_id: string, patch: { mode: string }) => { mode = patch.mode; return {}; });
    nekko.getSession = vi.fn(async () => ({ id: 'n', providerId: 'p', modelId: 'm', mode, messages: [] }));
    expect(await h['chats.start']({ text: 'hello' })).toEqual({ id: 'n' });
    expect(nekko.setSessionOptions).toHaveBeenCalledWith('n', { mode: 'guardrails' });
    expect(nekko.sendChat).toHaveBeenCalledTimes(1);
  });

  it('limits how often a plugin can start chats, show toasts or switch views', async () => {
    useStore.setState({ pushToast: vi.fn(), setView: vi.fn(), settings: {}, activeProviderId: 'p', activeModelId: 'm' } as never);
    for (let i = 0; i < 5; i++) h['ui.toast']({ text: 'hi' });
    expect(() => h['ui.toast']({ text: 'hi' })).toThrow(/too many/);
    for (let i = 0; i < 5; i++) h['view.open']({ view: 'models' });
    expect(() => h['view.open']({ view: 'models' })).toThrow(/too many/);
    nekko.createSession = vi.fn(async () => ({ id: 'n', messages: [] }));
    nekko.getSession = vi.fn(async () => ({ id: 'n', providerId: 'p', modelId: 'm', messages: [] }));
    for (let i = 0; i < 3; i++) await h['chats.start']({ text: 'hi' });
    await expect(h['chats.start']({ text: 'hi' })).rejects.toThrow(/too many/);
    // Another plugin has its own allowance.
    expect(() => modHandlers({ id: 'com.example.other', name: 'Other' })['ui.toast']({ text: 'hi' })).not.toThrow();
  });

  it("lists chats without incognito ones and reads only a chat's words", async () => {
    useStore.setState({ sessions: [{ id: 'a', title: 'A', updatedAt: 2 }, { id: 'b', title: 'B', updatedAt: 1, incognito: true }] } as never);
    expect(await h['chats.list'](undefined)).toEqual([{ id: 'a', title: 'A', updatedAt: 2 }]);
    nekko.getSession = vi.fn(async () => ({ id: 'a', messages: [
      { id: 'u', role: 'user', content: 'hi', createdAt: 1 },
      { id: 't', role: 'tool', content: 'secret tool output', createdAt: 2 },
      { id: 'r', role: 'assistant', content: [{ type: 'text', text: 'hello' }], createdAt: 3 },
    ] }));
    expect(await h['chats.messages']({ id: 'a' })).toEqual([
      { id: 'u', role: 'user', text: 'hi', at: 1 },
      { id: 'r', role: 'assistant', text: 'hello', at: 3 },
    ]);
  });

  it('names the plugin on its toasts', () => {
    const pushToast = vi.fn();
    useStore.setState({ pushToast } as never);
    h['ui.toast']({ text: 'GPUs are hot' });
    expect(pushToast).toHaveBeenCalledWith('info', 'GPU kit: GPUs are hot');
  });

  it('runs a tool as the plugin, and only the tool and its input go to the engine', async () => {
    nekko.pluginRunTool = vi.fn(async () => ({ isError: false, output: 'notes.txt' }));
    expect(await h['tools.run']({ tool: 'list_dir', input: { path: '.' }, folders: ['/'] })).toEqual({ isError: false, output: 'notes.txt' });
    expect(nekko.pluginRunTool).toHaveBeenCalledWith('com.example.gpu', { tool: 'list_dir', input: { path: '.' } });
    await expect(h['tools.run']({ input: {} })).rejects.toThrow();
  });
});

describe('chat panel store (#5069)', () => {
  it('is given only to a chat panel, and reaches the engine with its plugin and its own chat', async () => {
    expect(h).not.toHaveProperty('chatStore.get');
    const chat: { id: string | null } = { id: 'chatA' };
    const panel = modHandlers({ id: 'com.example.gpu', name: 'GPU kit' }, () => chat.id);
    nekko.pluginChatGet = vi.fn(async () => ({ ok: true, value: 3 }));
    nekko.pluginChatSet = vi.fn(async () => ({ ok: true, value: null }));
    nekko.pluginChatKeys = vi.fn(async () => ({ ok: true, value: ['counter'] }));
    expect(await panel['chatStore.get']({ key: 'counter' })).toBe(3);
    expect(nekko.pluginChatGet).toHaveBeenCalledWith('com.example.gpu', 'chatA', 'counter');
    await panel['chatStore.set']({ key: 'counter', value: 4 });
    expect(nekko.pluginChatSet).toHaveBeenCalledWith('com.example.gpu', 'chatA', 'counter', 4);
    await panel['chatStore.set']({ key: 'counter' });
    expect(nekko.pluginChatSet).toHaveBeenLastCalledWith('com.example.gpu', 'chatA', 'counter', null);
    expect(await panel['chatStore.keys']({})).toEqual(['counter']);
    // The panel moved to another chat: its next call is for that chat.
    chat.id = 'chatB';
    await panel['chatStore.get']({ key: 'counter' });
    expect(nekko.pluginChatGet).toHaveBeenLastCalledWith('com.example.gpu', 'chatB', 'counter');
  });

  it('refuses a bad key and a panel with no chat, and sends nothing', async () => {
    const chat: { id: string | null } = { id: null };
    const panel = modHandlers({ id: 'com.example.gpu', name: 'GPU kit' }, () => chat.id);
    nekko.pluginChatGet = vi.fn(async () => ({ ok: true, value: 1 }));
    await expect(panel['chatStore.keys']({})).rejects.toThrow('this panel is not under a chat');
    chat.id = 'chatA';
    // A bad key fails with the engine's own code, so the panel can tell it apart (#5109).
    await expect(panel['chatStore.get']({ key: '../x' })).rejects.toMatchObject({ message: 'bad key', code: 'bad_key' });
    expect(nekko.pluginChatGet).not.toHaveBeenCalled();
  });

  it('passes the engine code of a failed call through, and none when it has none', async () => {
    const panel = modHandlers({ id: 'com.example.gpu', name: 'GPU kit' }, () => 'chatA');
    nekko.pluginChatSet = vi.fn(async () => ({ ok: false, error: 'this chat holds too many keys', code: 'full' }));
    const full = await (panel['chatStore.set']({ key: 'k', value: 1 }) as Promise<unknown>).catch((e: Error) => e);
    expect(full).toMatchObject({ message: 'this chat holds too many keys', code: 'full' });
    nekko.pluginChatGet = vi.fn(async () => ({ ok: false, error: 'something else', code: null }));
    const plain = await (panel['chatStore.get']({ key: 'k' }) as Promise<unknown>).catch((e: Error) => e);
    expect(plain).toBeInstanceOf(Error);
    expect(plain).not.toHaveProperty('code');
  });
});
