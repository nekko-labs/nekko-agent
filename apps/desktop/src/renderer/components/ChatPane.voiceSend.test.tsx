// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AgentEvent, SendOptions, Session, SessionSummary } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { __resetSessionCache } from '../sessionCache.js';
import { ChatPane } from './ChatPane.js';
import { saveDraft } from '../composerDrafts.js';
import { voiceListener } from '../voiceActions.js';
import { __resetLiveRuns, applyEvent } from '../liveRuns.js';
import { PaneVisibleContext } from '../paneVisibility.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no layout: stand-ins for what the pane measures with.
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

const capture = vi.hoisted(() => ({ tail: [] as number[], onSegment: (_wav: number[]) => {} }));
vi.mock('../voiceCapture.js', () => ({ startVoiceCapture: vi.fn(async ({ onSegment }) => {
  capture.onSegment = onSegment;
  return { stop: () => capture.tail, abort: () => {} };
}) }));

const session = (extra: Partial<Session> = {}): Session => ({
  id: 'chat-1', title: 'Chat', createdAt: 0, updatedAt: 1, providerId: 'p', modelId: 'm',
  messages: [{ id: 'u1', role: 'user', content: 'hi', createdAt: 0 }, { id: 'a1', role: 'assistant', content: 'hello', createdAt: 0 }],
  ...extra,
}) as Session;
const summaryOf = (s: Session, extra: Record<string, unknown> = {}): SessionSummary => {
  const { messages, ...rest } = s;
  return { ...rest, messageCount: messages.length, exchangeCount: messages.length, transcriptTokens: 1, stalled: false, prUrls: [], imageCount: 0, ...extra } as unknown as SessionSummary;
};

let root: Root | undefined;
let host: HTMLElement;
afterEach(() => { act(() => root?.unmount()); root = undefined; __resetSessionCache(); __resetLiveRuns(); });

async function mountPane(stored: { current: Session }, summaries: () => SessionSummary[]) {
  const listeners = new Set<(e: AgentEvent) => void>();
  const calls = { getSession: 0, suggestReplies: 0, listSessionSummaries: 0, nextAgentWatchAt: 0 };
  const bridge = new Proxy({
    getSession: async () => { calls.getSession++; return structuredClone(stored.current); },
    suggestReplies: async () => { calls.suggestReplies++; return { next: 'Next', options: ['Go on'] }; },
    listSessionSummaries: async () => { calls.listSessionSummaries++; return summaries(); },
    onAgentEvent: (fn: (e: AgentEvent) => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    onRunOrphaned: () => () => {},
    nextAgentWatchAt: async () => { calls.nextAgentWatchAt++; return null; },
    listAgentWatches: async () => [],
    getGitStatus: async () => ({ repo: false }),
    listModels: async () => [{ id: 'm', name: 'm', providerId: 'p' }],
  } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : (k.startsWith('on') ? () => () => {} : async () => null)) });
  (window as unknown as { nekko: unknown }).nekko = bridge;
  useStore.setState({ providers: [{ id: 'p', name: 'Local', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:1', enabled: true }] as never, models: [{ id: 'm', name: 'm', providerId: 'p' }] as never, sessions: summaries() });
  host = document.createElement('div');
  root = createRoot(host);
  const show = (visible: boolean) => act(async () => {
    root!.render(<PaneVisibleContext.Provider value={visible}><ChatPane sessionId="chat-1" /></PaneVisibleContext.Provider>);
  });
  await show(true);
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  calls.getSession = 0; calls.suggestReplies = 0; calls.listSessionSummaries = 0; calls.nextAgentWatchAt = 0;
  // The app folds every event into the live runs before any pane hears it.
  const emit = (e: AgentEvent) => act(async () => { applyEvent(e); for (const fn of [...listeners]) fn(e); await new Promise((r) => setTimeout(r, 50)); });
  return { calls, emit, bridge, listeners, show };
}

describe('Send while dictating', () => {
  const initial = useStore.getState().settings;
  afterEach(() => { voiceListener.abort(); act(() => { useStore.setState({ settings: initial }); }); });

  const dictate = async () => {
    saveDraft('chat-1', { text: '', images: [], videos: [] });
    const stored = { current: session() };
    const { bridge, show } = await mountPane(stored, () => [summaryOf(stored.current)]);
    let say!: (words: string) => void;
    let fail!: (error: Error) => void;
    const sendChat = vi.fn(async ({ clientMessageId }: SendOptions) => { stored.current = { ...stored.current, clientMessageIds: [clientMessageId!] }; });
    Object.assign(bridge, {
      sendChat, voiceStatus: async () => ({ installed: true }),
      voiceTranscribe: () => new Promise<string>((yes, no) => { say = yes; fail = no; }),
    });
    await act(async () => { useStore.setState({ activeSessionId: 'chat-1', settings: { ...initial, voice: { enabled: true, introSeen: true } } } as never); });
    capture.tail = [1];
    await act(async () => { await voiceListener.start('chat-1'); });
    const settle = () => act(async () => { await new Promise(r => setTimeout(r, 50)); });
    return { sendChat, settle, show, say: (w: string) => say(w), fail: (e: Error) => fail(e) };
  };
  /** Words already in the box: another part of the app adds them as a person's typing would. */
  const voiceTyped = (text: string) => useStore.setState({ composerInbox: { sessionId: 'chat-1', text, run: false } } as never);
  const button = () => host.querySelector<HTMLButtonElement>('[data-composer-action]');

  it('takes one press in an empty box, waits for the last words, and sends them once', async () => {
    const v = await dictate();
    expect(button()?.dataset.composerAction).toBe('send');
    expect(button()!.disabled).toBe(false);
    act(() => button()!.click());
    await v.settle();
    expect(voiceListener.snapshot().listening).toBe(false);
    expect(v.sendChat).not.toHaveBeenCalled();
    expect(button()!.disabled).toBe(true);
    v.say('Fix the login page.');
    await v.settle();
    expect(v.sendChat).toHaveBeenCalledOnce();
    expect(v.sendChat).toHaveBeenCalledWith(expect.objectContaining({ text: 'Fix the login page.' }));
  });

  it('does the same on Enter, and a second Enter adds nothing', async () => {
    const v = await dictate();
    const box = host.querySelector<HTMLElement>('.composer [contenteditable]')!;
    const enter = () => act(() => { box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    enter(); enter();
    await v.settle();
    v.say('Run the tests.');
    await v.settle();
    expect(v.sendChat).toHaveBeenCalledOnce();
  });

  it('keeps the draft and sends nothing when the last words are lost', async () => {
    const v = await dictate();
    act(() => voiceTyped('Typed first.'));
    act(() => button()!.click());
    await v.settle();
    v.fail(new Error('engine down'));
    await v.settle();
    expect(v.sendChat).not.toHaveBeenCalled();
    expect(host.querySelector('.composer [contenteditable]')!.textContent).toContain('Typed first.');
  });

  it('keeps the successful tail in the draft when a segment failed before Send', async () => {
    const v = await dictate();
    capture.onSegment([1]);
    await v.settle();
    v.fail(new Error('engine down'));
    await v.settle();
    act(() => button()!.click());
    await v.settle();
    v.say('The remaining words.');
    await v.settle();
    expect(v.sendChat).not.toHaveBeenCalled();
    expect(host.querySelector('.composer [contenteditable]')!.textContent).toContain('The remaining words.');
  });

  it.each([false, true])('parks the pending send on leaving the pane (returned before tail: %s)', async (returned) => {
    const v = await dictate();
    act(() => button()!.click());
    await v.settle();
    await v.show(false);
    if (returned) await v.show(true);
    v.say('Keep these words here.');
    await v.settle();
    expect(v.sendChat).not.toHaveBeenCalled();
    if (!returned) await v.show(true);
    expect(host.querySelector('.composer [contenteditable]')!.textContent).toContain('Keep these words here.');
  });

  it('sends once when the last words say to send, and keeps what follows in the draft', async () => {
    const v = await dictate();
    act(() => button()!.click());
    await v.settle();
    v.say('Fix the login page. Nekko, send it. Then check the logs. Nekko, send it.');
    await v.settle();
    expect(v.sendChat).toHaveBeenCalledOnce();
    expect(v.sendChat).toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining('Fix the login page') }));
    expect(host.querySelector('.composer [contenteditable]')!.textContent).toContain('Then check the logs.');
  });

  it('sends nothing partial when the last words say to send but earlier ones were lost', async () => {
    const v = await dictate();
    capture.onSegment([1]);
    await v.settle();
    v.fail(new Error('engine down'));
    await v.settle();
    act(() => button()!.click());
    await v.settle();
    v.say('And the rest. Nekko, send it.');
    await v.settle();
    expect(v.sendChat).not.toHaveBeenCalled();
    expect(host.querySelector('.composer [contenteditable]')!.textContent).toContain('And the rest.');
  });

  it('sends nothing when nothing was said', async () => {
    const v = await dictate();
    capture.tail = [];
    act(() => button()!.click());
    await v.settle();
    expect(v.sendChat).not.toHaveBeenCalled();
    expect(button()?.dataset.composerAction).toBe('talk');
  });
});
