import { useEffect, useRef, useState } from 'react';
import type { PluginPermission, SurfaceEntry } from '@nekko-agent/shared';
import { modFrameUrl } from '../../modPolicy.js';
import { windowChrome } from '../chrome.js';
import { MissingSurface } from '../components/MissingSurface.js';
import { useStore } from '../store.js';
import { createBridgeHost } from './bridge.js';
import { guardFocus } from './focusGuard.js';
import { modHandlers } from './handlers.js';

/*
 * A plugin's panel or monitor in its sandbox (#4333, spec platform/plugins).
 *
 * The frame loads nekko-mod://<plugin>/<entry> with `sandbox="allow-scripts"`
 * and no `allow-same-origin`, so it has an opaque origin: no cookies, storage,
 * engine token, preload or Node, and only the files and hosts the engine's
 * content policy allows. Its one way to the app is a MessagePort handed over
 * once, on its first load: if the frame later loads anything else (it
 * navigated away, or reloaded itself), the port is closed and never handed
 * over again, so no other page can pick up the plugin's permissions.
 *
 * Protocol for the page: `message` event `{ type: 'nekko-bridge', version: 1,
 * theme }` with the port in `ports[0]`; calls `{ id, method, params }` answer
 * `{ id, result }` or `{ id, error: { code, message } }`; the app sends
 * `{ type: 'theme', theme }` when the look changes.
 *
 * A chat.footer panel (#5069) also gets `chatId` in that handshake (the chat it
 * sits under, or null), and `{ type: 'chat', chatId }` when the chat changes.
 * Other panels get neither: the field is added, nothing else changes.
 *
 * A status bar item (#4976) calls `status.set { text }` and gets
 * `{ type: 'click' }` when the person clicks it; its frame is never shown.
 */

/** The app's look, so a panel can match it. */
const THEME_VARS = ['--paper', '--surface', '--surface-2', '--ink', '--ink-soft', '--ink-faint', '--line', '--accent', '--accent-2', '--accent-soft', '--font-sans', '--font-mono'];

export function themeForFrame(): { mode: string; vars: Record<string, string> } {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const vars: Record<string, string> = {};
  for (const v of THEME_VARS) {
    const value = style.getPropertyValue(v).trim();
    if (value) vars[v] = value;
  }
  return { mode: root.getAttribute('data-theme') ?? 'light', vars };
}

/**
 * `onLeave` also says when Nekko stopped the page for taking the keyboard.
 *
 * `onReady` serves `layout.ready` to the page (a custom layout says it drew,
 * #4336); `onLeave` replaces the "left its page" note when the page navigates
 * away, so a layout can fall back to Nekko's page instead.
 *
 * `chatId` is given only by a chat.footer panel (#5069): the chat it sits
 * under, or null when there is none. Leave it out for every other slot.
 *
 * `onStatus` is given only by a status bar item (#4976): it takes the text the
 * page sets, and '' when the page loads again or goes. Each rise of `clicks`
 * tells the page about one click.
 */
export function ModFrame({ surface, onReady, onLeave, chatId, onStatus, clicks = 0 }: { surface: SurfaceEntry; onReady?: () => void; onLeave?: (why: 'page' | 'focus') => void; chatId?: string | null; onStatus?: (text: string) => void; clicks?: number }) {
  const plugin = surface.from?.plugin ?? '';
  const name = surface.from?.name ?? plugin;
  const granted = useStore((s) => s.pluginGrants[plugin]);
  // A change in what the plugin may do loads the page again, with a bridge for the new grants.
  const grantsKey = granted ? granted.join(',') : null;
  // A new version of the plugin (an update, or a save under `plugin dev`) loads the page again too.
  const content = useStore((s) => s.pluginContent?.[plugin] ?? '');
  const url = surface.entry ? modFrameUrl(plugin, surface.entry) : null;
  const ref = useRef<HTMLIFrameElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [left, setLeft] = useState<false | 'page' | 'focus'>(false);
  // Read when called, so a new callback each render doesn't reload the page.
  const calls = useRef({ onReady, onLeave, onStatus });
  calls.current = { onReady, onLeave, onStatus };
  const statusItem = !!onStatus;
  const serveReady = !!onReady;
  const chatPanel = chatId !== undefined;
  // Read when called, so a switch of chat is seen by the handlers without reloading the page.
  const chatNow = useRef<string | null>(chatId ?? null);
  chatNow.current = chatId ?? null;
  const openPort = useRef<MessagePort | null>(null);

  useEffect(() => {
    const frame = ref.current;
    if (!frame || !url || !granted) return;
    calls.current.onStatus?.('');
    let loads = 0;
    let port: MessagePort | null = null;
    let stop: (() => void) | null = null;
    const close = () => { stop?.(); stop = null; port = null; openPort.current = null; };
    const onLoad = () => {
      loads += 1;
      if (loads > 1) {
        close();
        calls.current.onStatus?.('');
        if (calls.current.onLeave) calls.current.onLeave('page'); else setLeft('page');
        return;
      }
      const channel = new MessageChannel();
      port = channel.port1;
      openPort.current = port;
      const handlers = modHandlers({ id: plugin, name }, chatPanel ? () => chatNow.current : undefined, statusItem ? (text) => calls.current.onStatus?.(text) : undefined);
      if (serveReady) handlers['layout.ready'] = () => { calls.current.onReady?.(); return null; };
      stop = createBridgeHost(channel.port1, { granted: granted as PluginPermission[], handlers });
      // An opaque origin can't be named as a target; the first-load rule above keeps the port with this page.
      frame.contentWindow?.postMessage(
        { type: 'nekko-bridge', version: 1, theme: themeForFrame(), ...(chatPanel ? { chatId: chatNow.current } : {}) },
        '*',
        [channel.port2],
      );
    };
    // The look follows the app: a theme or preset change re-sends it.
    const observer = new MutationObserver(() => port?.postMessage({ type: 'theme', theme: themeForFrame() }));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-preset', 'style'] });
    frame.addEventListener('load', onLoad);
    return () => { frame.removeEventListener('load', onLoad); observer.disconnect(); close(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- grantsKey stands for granted
  }, [url, grantsKey, content, plugin, name, attempt, serveReady, chatPanel, statusItem]);

  // The page gets the keyboard only when the person gives it. A status bar item's hidden page has a stricter rule of its own.
  useEffect(() => {
    const frame = ref.current;
    if (!frame || !url || !granted || statusItem) return;
    return guardFocus(frame, { layout: serveReady, onStop: () => { if (calls.current.onLeave) calls.current.onLeave('focus'); else setLeft('focus'); } });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- grantsKey stands for granted
  }, [url, grantsKey, content, attempt, serveReady, statusItem, left]);

  // The chat changed under a chat panel: say so on its open bridge, without reloading the page.
  useEffect(() => {
    if (chatId === undefined) return;
    openPort.current?.postMessage({ type: 'chat', chatId: chatId ?? null });
  }, [chatId]);

  // The person clicked the status bar item: the page decides what to do about it.
  const told = useRef(clicks);
  useEffect(() => {
    if (clicks > told.current) openPort.current?.postMessage({ type: 'click' });
    told.current = clicks;
  }, [clicks]);

  if (!surface.from || !url) return <MissingSurface id={surface.id} compact />;
  // Frames load through the desktop's nekko-mod:// handler; a browser tab has none.
  if (!windowChrome) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 p-3 text-center text-sm text-ink-soft" role="note">
        <strong className="text-ink">{surface.label}</strong>
        <span>Plugin panels open in the Nekko desktop app.</span>
      </div>
    );
  }
  if (granted === undefined) return <div className="h-full w-full" aria-busy="true" />;
  if (left) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 p-3 text-center text-sm text-ink-soft" role="note" data-mod-frame-left={surface.id}>
        <strong className="text-ink">{surface.label} {left === 'page' ? 'left its page' : 'was stopped'}</strong>
        <span className="max-w-md">{left === 'page' ? `The panel from ${name} opened something else, so Nekko disconnected it.` : `The panel from ${name} kept taking the keyboard while you were using something else.`}</span>
        <button type="button" className="btn btn-ghost mt-1" onClick={() => { setLeft(false); setAttempt((n) => n + 1); }}>Reload panel</button>
      </div>
    );
  }
  return (
    <iframe
      key={`${attempt}:${grantsKey}:${content}`}
      ref={ref}
      src={url}
      title={`${surface.label} (from ${name})`}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      allow=""
      className="block h-full w-full border-0 bg-transparent"
      data-mod-frame={surface.id}
    />
  );
}
