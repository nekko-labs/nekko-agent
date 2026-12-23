import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// The bridge a plugin's panel template ships: BRIDGE_JS in crates/nekko-plugins/src/authoring.rs.
// The test runs that exact script against a stand-in window and a real MessagePort.
const source = readFileSync(join(__dirname, '../../../../../crates/nekko-plugins/src/authoring.rs'), 'utf8');
const BRIDGE = /const BRIDGE_JS: &str = r#"([\s\S]*?)"#;/.exec(source)?.[1] ?? '';

const ports: MessagePort[] = [];
afterEach(() => { for (const p of ports.splice(0)) p.close(); });

/**
 * Loads the template under a frame that Nekko hands `handshake` extras to. By default
 * the host echoes each call back as its result; `answer` replies some other way.
 */
function load(handshake: Record<string, unknown>, answer?: (message: { id: number; method: string; params: unknown }) => object) {
  expect(BRIDGE).toContain('chatStore');
  const listeners: Array<(e: unknown) => void> = [];
  const win: Record<string, any> = { addEventListener: (_: string, fn: (e: unknown) => void) => listeners.push(fn) };
  const doc = { documentElement: { dataset: {} as Record<string, string>, style: { setProperty() {} } } };
  new Function('window', 'document', BRIDGE)(win, doc);

  const channel = new MessageChannel();
  ports.push(channel.port1, channel.port2);
  const sent: Array<{ id: number; method: string; params: unknown }> = [];
  channel.port1.onmessage = (e: MessageEvent) => {
    sent.push(e.data);
    const reply = answer ? answer(e.data) : { result: { method: e.data.method, params: e.data.params } };
    channel.port1.postMessage({ id: e.data.id, ...reply });
  };
  for (const fn of listeners) {
    fn({ data: { type: 'nekko-bridge', version: 1, theme: { mode: 'dark', vars: {} }, ...handshake }, ports: [channel.port2] });
  }
  return {
    bridge: win.nekkoBridge,
    sent,
    // Done once the bridge has had the message, however busy the machine: its own listener was there first.
    send: async (message: unknown) => {
      const arrived = new Promise((resolve) => channel.port2.addEventListener('message', resolve, { once: true }));
      channel.port1.postMessage(message);
      await arrived;
    },
  };
}

describe('panel template bridge (nekko-bridge.js)', () => {
  it('gives a chat.footer panel its chat and sends chatStore calls in the bridge shape', async () => {
    const { bridge, sent } = load({ chatId: 'chat-1' });
    await bridge.ready;
    expect(bridge.chatId).toBe('chat-1');

    expect(await bridge.chatStore.set('count', 3)).toEqual({ method: 'chatStore.set', params: { key: 'count', value: 3 } });
    expect(await bridge.chatStore.get('count')).toEqual({ method: 'chatStore.get', params: { key: 'count' } });
    expect(await bridge.chatStore.delete('count')).toEqual({ method: 'chatStore.delete', params: { key: 'count' } });
    expect(await bridge.chatStore.keys()).toEqual({ method: 'chatStore.keys', params: {} });
    await bridge.chatStore.set('note', null);

    expect(sent.map((m) => m.method)).toEqual(['chatStore.set', 'chatStore.get', 'chatStore.delete', 'chatStore.keys', 'chatStore.set']);
    expect(sent[0]).toMatchObject({ params: { key: 'count', value: 3 } });
    expect(sent[4]).toMatchObject({ params: { key: 'note', value: null } });
  });

  it('rejects a failed chat call with an Error whose code is the engine code', async () => {
    const { bridge } = load({ chatId: 'chat-1' }, () => ({ error: { code: 'too_large', message: 'chatStore.set failed' } }));
    await bridge.ready;
    const err = (await bridge.chatStore.set('big', 'x').catch((e: unknown) => e)) as Error & { code?: string };
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('chatStore.set failed');
    expect(err.code).toBe('too_large');
  });

  it('follows the chat message, and reads null when the chat is gone', async () => {
    const { bridge, sent, send } = load({ chatId: 'chat-1' });
    await bridge.ready;
    const seen: Array<string | null> = [];
    bridge.onChat((id: string | null) => seen.push(id));

    await send({ type: 'chat', chatId: 'chat-2' });
    expect(bridge.chatId).toBe('chat-2');
    await bridge.chatStore.get('k');
    expect(sent.at(-1)).toMatchObject({ method: 'chatStore.get' });

    await send({ type: 'chat', chatId: null });
    expect(bridge.chatId).toBeNull();
    await expect(bridge.chatStore.get('k')).rejects.toThrow('no chat');
    expect(seen).toEqual(['chat-2', null]);
  });

  it('rejects chatStore outside a chat.footer panel, and keeps the other helpers working', async () => {
    const { bridge, sent } = load({});
    await bridge.ready;
    expect(bridge.chatId).toBeNull();
    await expect(bridge.chatStore.set('count', 1)).rejects.toThrow('only in a chat.footer panel');
    await expect(bridge.chatStore.keys()).rejects.toThrow('only in a chat.footer panel');
    expect(sent).toHaveLength(0);

    expect(await bridge.call('ui.toast', { text: 'hi' })).toEqual({ method: 'ui.toast', params: { text: 'hi' } });
    expect(sent.map((m) => m.method)).toEqual(['ui.toast']);
  });
});
