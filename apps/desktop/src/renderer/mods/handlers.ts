import { officialSurface } from '@nekko-agent/shared';
import type { BridgeHandler } from './bridge.js';
import { useStore, type View } from '../store.js';

/*
 * What a plugin's frame can ask of the app (#4333). The bridge host checks
 * each method's permission before any of these runs (bridge.ts), so these
 * only shape what goes back: plain data, short, and nothing a frame didn't
 * need (no file paths, no settings, no tokens).
 */

const MAX_TEXT = 20_000;
const MAX_STORED = 64 * 1024;
const MAX_TOAST = 200;

const obj = (p: unknown): Record<string, unknown> => (p && typeof p === 'object' && !Array.isArray(p) ? p as Record<string, unknown> : {});
const text = (v: unknown, max = MAX_TEXT): string => {
  if (typeof v !== 'string' || !v.trim()) throw new Error('text is required');
  return v.slice(0, max);
};
const key = (v: unknown): string => {
  if (typeof v !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(v)) throw new Error('bad key');
  return v;
};

/** A message's words, without pictures, tool output or reasoning. */
function words(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join('');
  return '';
}

/** The handlers for one plugin's frames. */
export function modHandlers(plugin: { id: string; name: string }): Record<string, BridgeHandler> {
  const storageKey = (k: string) => `nekko.mod.${plugin.id}.${k}`;
  const send = async (sessionId: string, message: string) => {
    const s = await window.nekko.getSession(sessionId);
    if (!s) throw new Error('no such chat');
    const st = useStore.getState();
    const providerId = s.providerId || st.activeProviderId;
    const modelId = s.modelId || st.activeModelId;
    if (!providerId || !modelId) throw new Error('no model');
    await window.nekko.sendChat({ sessionId, providerId, modelId, text: message });
  };
  return {
    'ui.toast': (p) => { useStore.getState().pushToast('info', `${plugin.name}: ${text(obj(p).text, MAX_TOAST)}`); return null; },
    'view.open': (p) => {
      const view = obj(p).view;
      if (typeof view !== 'string' || !officialSurface(`view.${view}`)) throw new Error('no such view');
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
      if (raw.length > MAX_STORED) throw new Error('too large');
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
      const s = await window.nekko.createSession();
      await send(s.id, message);
      void useStore.getState().refreshSessions?.();
      return { id: s.id };
    },
    'chats.send': async (p) => {
      const o = obj(p);
      if (typeof o.id !== 'string') throw new Error('id is required');
      await send(o.id, text(o.text));
      return null;
    },
    'chats.stop': async (p) => {
      const id = obj(p).id;
      if (typeof id !== 'string') throw new Error('id is required');
      await window.nekko.abortChat(id);
      return null;
    },
    'hardware.read': async () => {
      const [system, gpu] = await Promise.all([window.nekko.getSystemStats?.() ?? null, window.nekko.getGpuStats?.() ?? null]);
      return { system, gpu };
    },
    'usage.read': () => window.nekko.getUsageSummary(),
    // Only the file's name and text go back, never where it lives.
    'files.pick': async () => {
      const [path] = await window.nekko.openFilesDialog();
      if (!path) return null;
      const file = await window.nekko.readFile(path);
      if (file.binary) throw new Error('not a text file');
      return { name: path.split(/[\\/]/).pop() ?? 'file', text: file.content, truncated: file.truncated };
    },
    // The person picks where it goes, in the save dialog a download opens.
    'files.save': (p) => {
      const o = obj(p);
      const name = typeof o.name === 'string' && /^[^\\/:*?"<>|\u0000-\u001f]{1,120}$/.test(o.name) ? o.name : 'download.txt';
      const url = URL.createObjectURL(new Blob([text(o.text, 5_000_000)], { type: 'text/plain' }));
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
