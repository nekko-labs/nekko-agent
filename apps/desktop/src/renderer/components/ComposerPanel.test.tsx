// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Session, SessionSummary } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { __resetSessionCache } from '../sessionCache.js';
import { __resetLiveRuns } from '../liveRuns.js';
import { ChatPane } from './ChatPane.js';
import { ComposerStyleSection } from './ComposerStyleSection.js';
import * as panel from '../composerPanel.js';
import * as arrangement from '../arrangement.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class Observer { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal('ResizeObserver', Observer);
vi.stubGlobal('IntersectionObserver', Observer);
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;
(SVGElement.prototype as unknown as Record<string, unknown>).pauseAnimations ??= () => {};
(SVGElement.prototype as unknown as Record<string, unknown>).unpauseAnimations ??= () => {};
(SVGElement.prototype as unknown as Record<string, unknown>).getCurrentTime ??= () => 0;
(SVGElement.prototype as unknown as Record<string, unknown>).setCurrentTime ??= () => {};
Element.prototype.scrollTo ??= () => {};
Element.prototype.scrollIntoView ??= () => {};

const session = (extra: Partial<Session> = {}): Session => ({
  id: 'chat-1', title: 'Chat', createdAt: 0, updatedAt: 1, providerId: 'p', modelId: 'm',
  messages: [{ id: 'u1', role: 'user', content: 'hi', createdAt: 0 }, { id: 'a1', role: 'assistant', content: 'hello', createdAt: 0 }],
  ...extra,
}) as Session;
const summaryOf = (s: Session): SessionSummary => {
  const { messages, ...rest } = s;
  return { ...rest, messageCount: messages.length, exchangeCount: messages.length, transcriptTokens: 1, stalled: false, prUrls: [], imageCount: 0 } as unknown as SessionSummary;
};

let root: Root | undefined;
let host: HTMLDivElement;
const update = vi.fn(async (patch: { composerStyle?: string }) => ({ composerStyle: patch.composerStyle ?? 'card' }));

async function mountPane(stored: Session) {
  (window as unknown as { nekko: unknown }).nekko = new Proxy({
    getSession: async () => structuredClone(stored),
    listSessionSummaries: async () => [summaryOf(stored)],
    updateCustomizations: update,
    getGitStatus: async () => ({ repo: false }),
  } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : (k.startsWith('on') ? () => () => {} : async () => null)) });
  useStore.setState({ providers: [{ id: 'p', name: 'Local', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:1', enabled: true }] as never, models: [{ id: 'm', name: 'm', providerId: 'p' }] as never, sessions: [summaryOf(stored)] });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<ChatPane sessionId="chat-1" />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
}

beforeEach(() => { update.mockClear(); act(() => panel.resetComposerPanelForTests()); });
afterEach(() => { act(() => root?.unmount()); root = undefined; host?.remove(); __resetSessionCache(); __resetLiveRuns(); act(() => { panel.resetComposerPanelForTests(); arrangement.setArrangement(undefined); }); });

describe('the message box as a panel (#4958)', () => {
  it('stays the card by default and is drawn as a panel once chosen', async () => {
    await mountPane(session());
    expect(host.querySelector('.composer')).toBeTruthy();
    expect(host.querySelector('[data-composer-style="panel"]')).toBeNull();
    expect(host.querySelector('[data-composer-panel-head]')).toBeNull();
    act(() => panel.takeComposerStyle('panel'));
    const box = host.querySelector('[data-composer-style="panel"]');
    expect(box).toBeTruthy();
    expect(box!.querySelector('[data-composer-panel-head]')?.textContent).toContain('Message');
    // The same box: the editor, the Send button and the bar are the card's own.
    expect(box!.querySelector('[contenteditable]')).toBeTruthy();
    expect(box!.querySelector('[data-composer-action]')).toBeTruthy();
    expect(box!.querySelector('.composer-bar')).toBeTruthy();
    act(() => panel.takeComposerStyle('card'));
    expect(host.querySelector('[data-composer-style="panel"]')).toBeNull();
  });

  it('puts the model, folder and Mode in the panel bar, not in a row under it', async () => {
    await mountPane(session());
    const rowIn = (sel: string) => host.querySelector(sel)?.closest('.composer-bar') != null;
    expect(host.querySelector('[data-composer-mode-row]')).toBeTruthy();
    expect(rowIn('[data-composer-mode-row]')).toBe(false);
    act(() => panel.takeComposerStyle('panel'));
    expect(rowIn('[data-composer-mode-row]')).toBe(true);
  });

  it('tucks the card\'s bottom row into a drawer under it, and keeps it in the bar as a panel', async () => {
    await mountPane(session());
    const card = host.querySelector<HTMLElement>('.composer')!;
    const drawer = host.querySelector<HTMLElement>('[data-composer-drawer]');
    // The drawer follows the card as its sibling, so the + / Send bar ends the card.
    expect(drawer).toBeTruthy();
    expect(card.nextElementSibling).toBe(drawer);
    expect(card.contains(host.querySelector('[data-composer-mode-row]'))).toBe(false);
    expect(drawer!.querySelector('[data-composer-mode-row]')).toBeTruthy();
    act(() => panel.takeComposerStyle('panel'));
    expect(host.querySelector('[data-composer-drawer]')).toBeNull();
    expect(host.querySelector('[data-composer-style="panel"] [data-composer-mode-row]')).toBeTruthy();
  });

  it('shows QUEUE n in the header only while messages wait', async () => {
    act(() => panel.takeComposerStyle('panel'));
    await mountPane(session());
    expect(host.querySelector('[data-composer-panel-queue]')).toBeNull();
    act(() => root?.unmount());
    host.remove();
    await mountPane(session({ queue: [{ text: 'one' }, { text: 'two' }] } as Partial<Session>));
    expect(host.querySelector('[data-composer-panel-queue]')?.textContent).toBe('Queue 2');
  });

  it('hides and shows with Ctrl+` and with the header buttons, and ignores Cmd+`', async () => {
    act(() => panel.takeComposerStyle('panel'));
    await mountPane(session());
    const section = () => host.querySelector('.composer-section')!.getAttribute('data-composer-panel');
    // jsdom has no layout: say the pane is on screen.
    const pane2 = host.querySelector('[data-chat-surface="full"]') as HTMLElement;
    pane2.getClientRects = () => [{}] as unknown as DOMRectList;
    expect(section()).toBe('shown');
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '`', code: 'Backquote', metaKey: true, bubbles: true, cancelable: true })); });
    expect(section()).toBe('shown');
    act(() => { pane2.dispatchEvent(new KeyboardEvent('keydown', { key: '`', code: 'Backquote', ctrlKey: true, bubbles: true, cancelable: true })); });
    expect(section()).toBe('hidden');
    act(() => { pane2.dispatchEvent(new KeyboardEvent('keydown', { key: '`', code: 'Backquote', ctrlKey: true, bubbles: true, cancelable: true })); });
    expect(section()).toBe('shown');
    act(() => (host.querySelector('[data-composer-panel-hide]') as HTMLElement).click());
    expect(section()).toBe('hidden');
    act(() => (host.querySelector('[data-composer-panel-hide]') as HTMLElement).click());
    expect(section()).toBe('shown');
  });

  it('brings a hidden panel back when typing in the chat, and focuses the editor', async () => {
    act(() => panel.takeComposerStyle('panel'));
    await mountPane(session());
    const pane = host.querySelector('[data-chat-surface="full"]') as HTMLElement;
    pane.getClientRects = () => [{}] as unknown as DOMRectList;
    act(() => panel.hideComposerPanel());
    expect(host.querySelector('.composer-section')!.getAttribute('data-composer-panel')).toBe('hidden');
    const transcript = document.createElement('div');
    pane.appendChild(transcript);
    act(() => { transcript.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true, cancelable: true })); });
    expect(host.querySelector('.composer-section')!.getAttribute('data-composer-panel')).toBe('shown');
    expect(document.activeElement?.closest('.composer')).toBeTruthy();
  });

  it('does not take keys typed into another field', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    let fromInput: boolean | null = null;
    input.addEventListener('keydown', (e) => { fromInput = panel.isTypingIntoNothing(e); });
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    input.remove();
    expect(fromInput).toBe(false);
    expect(panel.isTypingIntoNothing(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true }))).toBe(false);
    expect(panel.isTypingIntoNothing(new KeyboardEvent('keydown', { key: 'Enter' }))).toBe(false);
  });
});

describe('resizing the panel', () => {
  const rect = (height: number) => ({ height, top: 0, bottom: height, left: 0, right: 100, width: 100, x: 0, y: 0, toJSON() {} }) as DOMRect;
  const drag = (box: HTMLElement, pane: HTMLElement, from: number, to: number) => {
    act(() => panel.startPanelResize({ preventDefault() {}, clientY: from } as unknown as React.PointerEvent, box, pane));
    act(() => { window.dispatchEvent(Object.assign(new Event('pointermove'), { clientY: to })); });
    act(() => { window.dispatchEvent(new Event('pointerup')); });
  };

  it('sets the height straight on the box and remembers it', () => {
    const box = document.createElement('div');
    const pane = document.createElement('div');
    box.getBoundingClientRect = () => rect(120);
    pane.getBoundingClientRect = () => rect(800);
    drag(box, pane, 500, 400);
    expect(box.style.height).toBe('220px');
    expect(window.localStorage.getItem('nekko.composer.panelHeight')).toBe('220');
    // Dragged back down, it is the new height.
    box.getBoundingClientRect = () => rect(220);
    drag(box, pane, 400, 500);
    expect(box.style.height).toBe('120px');
    expect(window.localStorage.getItem('nekko.composer.panelHeight')).toBe('120');
  });

  it('keeps the conversation at least its minimum and the panel at least its own', () => {
    const box = document.createElement('div');
    const pane = document.createElement('div');
    box.getBoundingClientRect = () => rect(150);
    pane.getBoundingClientRect = () => rect(500);
    drag(box, pane, 500, -2000);
    expect(box.style.height).toBe(`${500 - panel.PANEL_TRANSCRIPT_MIN_H}px`);
    box.getBoundingClientRect = () => rect(340);
    drag(box, pane, 100, 3000);
    expect(box.style.height).toBe(`${panel.PANEL_MIN_H}px`);
  });

  it('applies the remembered height to the panel and clears it on a double-click of the edge', async () => {
    act(() => panel.takeComposerStyle('panel'));
    act(() => panel.setComposerPanelHeight(260));
    await mountPane(session());
    const box = host.querySelector<HTMLElement>('[data-composer-style="panel"]')!;
    expect(box.style.height).toBe('260px');
    const grip = box.querySelector('[role="separator"]')!;
    act(() => { grip.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect(box.style.height).toBe('');
    expect(window.localStorage.getItem('nekko.composer.panelHeight')).toBeNull();
  });

  it('maximises and restores from the header', async () => {
    act(() => panel.takeComposerStyle('panel'));
    await mountPane(session());
    const max = () => host.querySelector('.composer-section')!.hasAttribute('data-panel-max');
    expect(max()).toBe(false);
    act(() => (host.querySelector('[data-composer-panel-max]') as HTMLElement).click());
    expect(max()).toBe(true);
    act(() => (host.querySelector('[data-composer-panel-max]') as HTMLElement).click());
    expect(max()).toBe(false);
  });
});

describe('the Look and layout setting', () => {
  it('switches between card and panel, saves it with the engine, and keeps it on this computer', async () => {
    (window as unknown as { nekko: unknown }).nekko = { updateCustomizations: update };
    host = document.createElement('div');
    root = createRoot(host);
    await act(async () => { root!.render(<ComposerStyleSection />); });
    const radio = (id: string) => [...host.querySelectorAll<HTMLElement>('[role="radio"]')][id === 'card' ? 0 : 1];
    expect(radio('card').getAttribute('aria-checked')).toBe('true');
    await act(async () => { radio('panel').click(); });
    expect(update).toHaveBeenCalledWith({ composerStyle: 'panel' });
    expect(radio('panel').getAttribute('aria-checked')).toBe('true');
    expect(window.localStorage.getItem('nekko.composerStyle')).toBe('panel');
    await act(async () => { radio('card').click(); });
    expect(update).toHaveBeenLastCalledWith({ composerStyle: 'card' });
    // Card is a choice too, so it wins over a plugin theme's arrangement.
    expect(window.localStorage.getItem('nekko.composerStyle')).toBe('card');
  });

  it('follows the engine document, and an older engine without the field changes nothing', () => {
    act(() => panel.takeComposerStyle('panel'));
    act(() => panel.takeComposerStyle(undefined));
    expect(window.localStorage.getItem('nekko.composerStyle')).toBe('panel');
    act(() => panel.takeComposerStyle(null));
    expect(window.localStorage.getItem('nekko.composerStyle')).toBeNull();
  });

  it('follows the editor arrangement until the person chooses, and their choice wins', async () => {
    const Probe = () => <span data-style>{panel.useComposerStyle()}</span>;
    host = document.createElement('div');
    root = createRoot(host);
    await act(async () => { root!.render(<Probe />); });
    const shown = () => host.textContent;
    expect(shown()).toBe('card');
    act(() => arrangement.setArrangement('editor'));
    expect(shown()).toBe('panel');
    expect(window.localStorage.getItem('nekko.composerStyle')).toBeNull();
    act(() => panel.takeComposerStyle('card'));
    expect(shown()).toBe('card');
    act(() => panel.takeComposerStyle(null));
    expect(shown()).toBe('panel');
    act(() => arrangement.setArrangement(undefined));
    expect(shown()).toBe('card');
  });
});
