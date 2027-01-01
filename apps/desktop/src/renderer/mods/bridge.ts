import { isChatStoreCode, type ChatStoreCode, type PluginPermission } from '@nekko-agent/shared';

/*
 * The only way a mod frame talks to the app (spec platform/plugins).
 * Each method names the permission it needs; the host refuses a call the
 * person did not grant before any handler sees it.
 */

/** Method to the permission it needs; null needs none. */
export const METHOD_PERMISSIONS: Readonly<Record<string, PluginPermission | null>> = {
  'ui.toast': null,
  'view.open': null,
  'storage.get': null,
  'storage.set': null,
  // A chat panel's own data for the chat it sits under (#5069): only a chat.footer frame is handed these.
  'chatStore.get': null,
  'chatStore.set': null,
  'chatStore.delete': null,
  'chatStore.keys': null,
  'chats.list': 'chats:read',
  'chats.messages': 'chats:content',
  'chats.start': 'chats:write',
  'chats.send': 'chats:write',
  'chats.stop': 'chats:write',
  'hardware.read': 'hardware:read',
  'usage.read': 'usage:read',
  'files.pick': 'files:read',
  'files.save': 'files:write',
  'tools.run': 'tools:run',
  // Only a layout's frame answers it (#4336): it says the layout drew.
  'layout.ready': null,
  // Only a status bar item's frame answers it (#4976): the text Nekko draws for it.
  'status.set': null,
};

export type BridgeHandler = (params: unknown) => unknown | Promise<unknown>;
/** `failed` for any failure; a chat store failure names its own code instead (#5109). */
export type BridgeError = { code: 'denied' | 'unknown' | 'failed' | ChatStoreCode; message: string };

/** Serves a mod's calls on `port`. Returns a function that stops serving. */
export function createBridgeHost(
  port: MessagePort,
  opts: { granted: readonly PluginPermission[]; handlers: Partial<Record<string, BridgeHandler>> },
): () => void {
  const reply = (id: string | number, body: { result: unknown } | { error: BridgeError }) => port.postMessage({ id, ...body });
  port.onmessage = async (e: MessageEvent) => {
    const msg = e.data as { id?: unknown; method?: unknown; params?: unknown } | null;
    if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string' || (typeof msg.id !== 'string' && typeof msg.id !== 'number')) return;
    const { id, method } = msg as { id: string | number; method: string };
    const handler = Object.hasOwn(METHOD_PERMISSIONS, method) && Object.hasOwn(opts.handlers, method) ? opts.handlers[method] : undefined;
    if (!handler) return reply(id, { error: { code: 'unknown', message: `${method} is not available` } });
    const needs = METHOD_PERMISSIONS[method];
    if (needs && !opts.granted.includes(needs)) return reply(id, { error: { code: 'denied', message: `${method} needs the ${needs} permission` } });
    try {
      reply(id, { result: await handler(msg.params) });
    } catch (e) {
      // The mod learns only that it failed: an error's text can carry paths or other private detail.
      // A chat store failure also passes its stable code, which names the cause and reveals nothing more.
      const code = (e as { code?: unknown } | null)?.code;
      reply(id, { error: { code: isChatStoreCode(code) ? code : 'failed', message: `${method} failed` } });
    }
  };
  port.start();
  return () => { port.onmessage = null; port.close(); };
}
