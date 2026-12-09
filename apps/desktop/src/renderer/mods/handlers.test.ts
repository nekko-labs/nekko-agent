// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '../store.js';
import { modHandlers } from './handlers.js';

const h = modHandlers({ id: 'com.example.gpu', name: 'GPU kit' });
const nekko: Record<string, ReturnType<typeof vi.fn>> = {};

beforeEach(() => {
  localStorage.clear();
  for (const k of Object.keys(nekko)) delete nekko[k];
  (window as unknown as { nekko: unknown }).nekko = new Proxy(nekko, { get: (t, k: string) => (t[k] ??= vi.fn(async () => null)) });
});

describe('mod bridge handlers', () => {
  it("keeps each plugin's storage to itself and small", async () => {
    await h['storage.set']({ key: 'last', value: { n: 1 } });
    expect(localStorage.getItem('nekko.mod.com.example.gpu.last')).toBe('{"n":1}');
    expect(await h['storage.get']({ key: 'last' })).toEqual({ n: 1 });
    expect(() => h['storage.set']({ key: '../x', value: 1 })).toThrow();
    expect(() => h['storage.set']({ key: 'big', value: 'x'.repeat(70_000) })).toThrow();
    await h['storage.set']({ key: 'last', value: null });
    expect(await h['storage.get']({ key: 'last' })).toBeNull();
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
