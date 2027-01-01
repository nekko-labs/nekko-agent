import { chatError, officialSurface, type ChatCallResult, type ChatMode } from '@nekko-agent/shared';
import type { BridgeHandler } from './bridge.js';
import { useStore, type View } from '../store.js';
import { askForPlugin } from './PluginAsk.js';

/*
 * What a plugin's frame can ask of the app (#4333). The bridge host checks
 * each method's permission before any of these runs (bridge.ts), so these
 * only shape what goes back: plain data, short, and nothing a frame didn't
 * need (no file paths, no settings, no tokens).
 */

const MAX_TEXT = 20_000;
const MAX_STORED = 64 * 1024;
/** All of one plugin's storage together. */
const MAX_STORED_TOTAL = 1024 * 1024;
const MAX_TOAST = 200;
const MAX_STATUS = 40;
/** File types a plugin may save; anything else is saved as text. */
const SAVE_TYPES = /\.(txt|md|csv|tsv|json|log)$/i;

/**
 * How often a plugin may do the things a person notices (#4337): calls past
 * the limit are refused, so a frame can't flood toasts, views or chats.
 */
const LIMITS: Record<string, { n: number; ms: number }> = {
  toast: { n: 5, ms: 10_000 },
  view: { n: 5, ms: 10_000 },
  start: { n: 3, ms: 60_000 },
  send: { n: 10, ms: 60_000 },
  status: { n: 30, ms: 10_000 },
};
const used = new Map<string, number[]>();

function limit(plugin: string, what: keyof typeof LIMITS) {
  const { n, ms } = LIMITS[what];
  const now = Date.now();
  const key = `${plugin}:${what}`;
  const recent = (used.get(key) ?? []).filter((t) => now - t < ms);
  if (recent.length >= n) throw new Error('too many calls, try again shortly');
  recent.push(now);
  used.set(key, recent);
}

/** For tests: forget past calls. */
export function resetPluginLimits() {
  used.clear();
}

/** How a chat runs tools, as its mode menu says. */
function modeOf(s: { mode?: ChatMode }): ChatMode {
  return s.mode ?? useStore.getState().settings?.defaultChatMode ?? 'guardrails';
}

const obj = (p: unknown): Record<string, unknown> => (p && typeof p === 'object' && !Array.isArray(p) ? p as Record<string, unknown> : {});
const text = (v: unknown, max = MAX_TEXT): string => {
  if (typeof v !== 'string' || !v.trim()) throw new Error('text is required');
  return v.slice(0, max);
};
const key = (v: unknown): string => {
  if (typeof v !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(v)) throw new Error('bad key');
  return v;
};

/** A status bar item's text as one short plain line: no line breaks, hidden or direction-changing characters. */
export function statusText(v: unknown): string {
  if (typeof v !== 'string') throw new Error('text is required');
  const line = v.slice(0, 1_000).replace(/\s+/g, ' ').replace(/\p{C}/gu, '').trim();
  const chars = [...line];
  return chars.length > MAX_STATUS ? `${chars.slice(0, MAX_STATUS - 1).join('').trimEnd()}…` : line;
}

/** A message's words, without pictures, tool output or reasoning. */
function words(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join('');
  return '';
}

const CHAT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A chat call's value, or its failure thrown with the engine's code (the bridge passes the code to the panel). */
function chatValue<T>(r: ChatCallResult<T>): T {
  if (r.ok) return r.value;
  throw chatError(r.error, r.code);
}

/**
 * A chat panel's own data for the chat it sits under (#5069). The frame names
 * no chat and no plugin: the app passes both, and the engine checks them again.
 */
function chatStoreHandlers(pluginId: string, chat: () => string | null): Record<string, BridgeHandler> {
  const chatId = () => {
    const id = chat();
    if (!id) throw new Error('this panel is not under a chat');
    if (!CHAT_ID.test(id)) throw chatError('this panel is not under a chat', 'bad_key');
    return id;
  };
  // The same rule the engine checks, failing with its `bad_key` code (#5109).
  const chatKey = (v: unknown) => {
    try {
      return key(v);
    } catch {
      throw chatError('bad key', 'bad_key');
    }
  };
  return {
    'chatStore.get': async (p) => chatValue(await window.nekko.pluginChatGet(pluginId, chatId(), chatKey(obj(p).key))),
    'chatStore.set': async (p) => {
      const o = obj(p);
      chatValue(await window.nekko.pluginChatSet(pluginId, chatId(), chatKey(o.key), o.value ?? null));
      return null;
    },
    'chatStore.delete': async (p) => {
      chatValue(await window.nekko.pluginChatDelete(pluginId, chatId(), chatKey(obj(p).key)));
      return null;
    },
    'chatStore.keys': async () => chatValue(await window.nekko.pluginChatKeys(pluginId, chatId())),
  };
}

/**
 * The handlers for one plugin's frames. `chat` is given only to a chat.footer
 * panel and says which chat it sits under now (null when there is none); the
 * other slots get no chatStore methods at all. `status` is given only to a
 * status bar item (#4976) and takes the text to draw; empty hides the item.
 */
export function modHandlers(plugin: { id: string; name: string }, chat?: () => string | null, status?: (text: string) => void): Record<string, BridgeHandler> {
  // ':' is in neither ids nor keys, so one plugin's keys never reach another's.
  const prefix = `nekko.mod:${plugin.id}:`;
  const storageKey = (k: string) => `${prefix}${k}`;
  const storedBytes = (except: string) => {
    let n = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k !== except && k.startsWith(prefix)) n += (localStorage.getItem(k) ?? '').length;
    }
    return n;
  };
  const send = async (sessionId: string, message: string) => {
    const s = await window.nekko.getSession(sessionId);
    if (!s || s.incognito) throw new Error('no such chat');
    // A plugin never writes into a chat that runs tools without asking.
    if (modeOf(s) === 'yolo') throw new Error('this chat runs tools without asking, so plugins can\'t write to it');
    const st = useStore.getState();
    const providerId = s.providerId || st.activeProviderId;
    const modelId = s.modelId || st.activeModelId;
    if (!providerId || !modelId) throw new Error('no model');
    await window.nekko.sendChat({ sessionId, providerId, modelId, text: message });
  };
  return {
    ...(chat ? chatStoreHandlers(plugin.id, chat) : {}),
    ...(status ? {
      'status.set': (p: unknown) => {
        const t = statusText(obj(p).text);
        limit(plugin.id, 'status');
        status(t);
        return null;
      },
    } : {}),
    'ui.toast': (p) => {
      const t = text(obj(p).text, MAX_TOAST);
      limit(plugin.id, 'toast');
      useStore.getState().pushToast('info', `${plugin.name}: ${t}`);
      return null;
    },
    'view.open': (p) => {
      const view = obj(p).view;
      if (typeof view !== 'string' || !officialSurface(`view.${view}`)) throw new Error('no such view');
      limit(plugin.id, 'view');
      useStore.getState().setView(view as View);
      return null;
    },
    'storage.get': (p) => {
      const raw = localStorage.getItem(storageKey(key(obj(p).key)));
      return raw === null ? null : JSON.parse(raw);
    },
    'storage.set': (p) => {
      const o = obj(p);
      const k = storageKey(key(o.key));
      if (o.value === undefined || o.value === null) { localStorage.removeItem(k); return null; }
      const raw = JSON.stringify(o.value);
      if (raw.length > MAX_STORED || storedBytes(k) + raw.length > MAX_STORED_TOTAL) throw new Error('too large');
      localStorage.setItem(k, raw);
      return null;
    },
    'chats.list': () => useStore.getState().sessions
      .filter((s) => !s.incognito)
      .map((s) => ({ id: s.id, title: s.title || 'Untitled chat', updatedAt: s.updatedAt })),
    'chats.messages': async (p) => {
      const id = obj(p).id;
      if (typeof id !== 'string') throw new Error('id is required');
      const s = await window.nekko.getSession(id);
      if (!s || s.incognito) throw new Error('no such chat');
      return s.messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => ({ id: m.id, role: m.role, text: words(m.content).slice(0, MAX_TEXT), at: m.createdAt }));
    },
    'chats.start': async (p) => {
      const message = text(obj(p).text);
      limit(plugin.id, 'start');
      const s = await window.nekko.createSession();
      // A chat a plugin starts asks when it matters, even if new chats run tools unasked.
      if (modeOf(s) === 'yolo') await window.nekko.setSessionOptions(s.id, { mode: 'guardrails' });
      await send(s.id, message);
      void useStore.getState().refreshSessions?.();
      return { id: s.id };
    },
    'chats.send': async (p) => {
      const o = obj(p);
      if (typeof o.id !== 'string') throw new Error('id is required');
      const t = text(o.text);
      limit(plugin.id, 'send');
      await send(o.id, t);
      return null;
    },
    'chats.stop': async (p) => {
      const id = obj(p).id;
      if (typeof id !== 'string') throw new Error('id is required');
      const s = await window.nekko.getSession(id);
      if (!s || s.incognito) throw new Error('no such chat');
      await window.nekko.abortChat(id);
      return null;
    },
    'hardware.read': async () => {
      const [system, gpu] = await Promise.all([window.nekko.getSystemStats?.() ?? null, window.nekko.getGpuStats?.() ?? null]);
      return { system, gpu };
    },
    'usage.read': () => window.nekko.getUsageSummary(),
    // Only the file's name and text go back, never where it lives.
    // Each file dialog starts from Nekko's sheet naming the plugin, with the person's click.
    'files.pick': async () => {
      if (!await askForPlugin({ plugin: plugin.name, title: `${plugin.name} wants to open a file`, message: 'It gets the file’s name and text, not where it is on this computer.', action: 'Choose a file' })) throw new Error('the person said no');
      const [path] = await window.nekko.openFilesDialog();
      if (!path) return null;
      const file = await window.nekko.readFile(path);
      if (file.binary) throw new Error('not a text file');
      return { name: path.split(/[\\/]/).pop() ?? 'file', text: file.content, truncated: file.truncated };
    },
    // The person picks where it goes, in the save dialog a download opens.
    'files.save': async (p) => {
      const o = obj(p);
      const asked = typeof o.name === 'string' && /^[^\\/:*?"<>|\u0000-\u001f]{1,120}$/.test(o.name) && !o.name.startsWith('.') ? o.name : 'download.txt';
      const name = SAVE_TYPES.test(asked) ? asked : `${asked}.txt`;
      const body = text(o.text, 5_000_000);
      if (!await askForPlugin({ plugin: plugin.name, title: `${plugin.name} wants to save ${name}`, message: 'You pick where it goes.', action: 'Save' })) throw new Error('the person said no');
      const url = URL.createObjectURL(new Blob([body], { type: 'text/plain' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: name });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      return null;
    },
    // The engine runs it as the plugin (#4334): only in the folders the person
    // picked, asking first unless they chose otherwise, and logged by name.
    'tools.run': async (p) => {
      const o = obj(p);
      if (typeof o.tool !== 'string') throw new Error('tool is required');
      const result = await window.nekko.pluginRunTool(plugin.id, { tool: o.tool, input: obj(o.input) });
      return { isError: result.isError, output: result.output };
    },
  };
}
