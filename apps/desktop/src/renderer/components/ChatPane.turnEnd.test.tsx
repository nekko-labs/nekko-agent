// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AgentEvent, SendOptions, Session, SessionSummary } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { __resetSessionCache } from '../sessionCache.js';
import { ChatPane } from './ChatPane.js';
import { __resetLiveRuns, applyEvent } from '../liveRuns.js';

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

vi.mock('./DictationButton.js', () => ({
  DictationButton: ({ onSend }: { onSend: () => void }) => <button data-test-voice-send onClick={onSend} />,
}));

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
  await act(async () => { root!.render(<ChatPane sessionId="chat-1" />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  calls.getSession = 0; calls.suggestReplies = 0; calls.listSessionSummaries = 0; calls.nextAgentWatchAt = 0;
  // The app folds every event into the live runs before any pane hears it.
  const emit = (e: AgentEvent) => act(async () => { applyEvent(e); for (const fn of [...listeners]) fn(e); await new Promise((r) => setTimeout(r, 50)); });
  return { calls, emit, bridge, listeners };
}

describe('submitted suggested replies', () => {
  const initial = useStore.getState().settings;
  afterEach(() => { act(() => { useStore.setState({ settings: initial }); }); });

  it.each(['sent', 'completion', 'queued', 'refused', 'resolved refusal', 'off', 'incognito'] as const)('reports only one accepted, eligible reply: %s', async (mode) => {
    const stored = { current: session({ incognito: mode === 'incognito', clientMessageIds: ['previous'] }) };
    const { bridge, emit, listeners } = await mountPane(stored, () => [summaryOf(stored.current)]);
    const capture = vi.fn(async () => null);
    const send = vi.fn(async ({ clientMessageId }: SendOptions) => {
      if (mode === 'refused') throw new Error('refused');
      if (mode === 'resolved refusal') {
        for (const fn of listeners) fn({ type: 'error', sessionId: 'chat-1', message: 'Provider not configured or disabled.' });
        return;
      }
      if (clientMessageId) stored.current = { ...stored.current, clientMessageIds: ['previous', clientMessageId] };
      if (mode !== 'completion') {
        for (const fn of listeners) fn({ type: 'session_meta', sessionId: 'chat-1', turnStarted: true });
      }
    });
    const queue = vi.fn(async () => stored.current);
    Object.assign(bridge, { telemetryCapture: capture, sendChat: send, queuePrompt: queue, runningSessions: async () => mode === 'queued' ? ['chat-1'] : [] });
    await act(async () => { useStore.setState({ settings: { ...initial, telemetry: { enabled: mode !== 'off', installId: 'test' } } } as never); });
    await emit({ type: 'done', sessionId: 'chat-1', messageId: 'a1' } as AgentEvent);
    const choice = host.querySelector<HTMLButtonElement>('[data-follow-up-choices] button');
    expect(choice?.textContent).toBe('Go on');
    expect(capture).not.toHaveBeenCalled();
    await act(async () => { choice!.click(); await new Promise(r => setTimeout(r, 100)); });
    expect(mode === 'queued' ? queue : send).toHaveBeenCalledOnce();
    expect(capture.mock.calls).toEqual(mode === 'sent' || mode === 'completion' || mode === 'queued'
      ? [['feature_used', { feature: 'prompt_reply', action: 'suggested', detail: 'chars_0' }]] : []);
  });

  it.each([true, false, null])('counts only a confirmed question answer: %s', async accepted => {
    const stored = { current: session() };
    const { bridge, emit } = await mountPane(stored, () => [summaryOf(stored.current)]);
    const capture = vi.fn(async () => null);
    const answerQuestion = vi.fn(async () => accepted);
    Object.assign(bridge, { telemetryCapture: capture, answerQuestion });
    await act(async () => { useStore.setState({ settings: { ...initial, telemetry: { enabled: true, installId: 'test' } } } as never); });
    await emit({ type: 'question', sessionId: 'chat-1', request: { callId: 'c1', askedAt: 0, questions: [
      { id: 'q1', header: 'Choice', question: 'Which?', options: [{ label: 'Private option' }, { label: 'Alternate' }] },
    ] } });
    act(() => host.querySelector<HTMLButtonElement>('[data-question-tone] [role=radio]')!.click());
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-question-next]')!.click(); });
    expect(answerQuestion).toHaveBeenCalledOnce();
    expect(capture.mock.calls).toEqual(accepted ? [['feature_used', { feature: 'prompt_question', action: 'suggested', detail: 'chars_0' }]] : []);
  });

  it('preserves a right-arrow suggestion when voice sends the draft', async () => {
    const stored = { current: session() };
    const { bridge, emit } = await mountPane(stored, () => [summaryOf(stored.current)]);
    const capture = vi.fn(async () => null);
    const sendChat = vi.fn(async ({ clientMessageId }: SendOptions) => {
      stored.current = { ...stored.current, clientMessageIds: [clientMessageId!] };
    });
    Object.assign(bridge, { telemetryCapture: capture, sendChat });
    await act(async () => { useStore.setState({ settings: { ...initial, telemetry: { enabled: true, installId: 'test' } } } as never); });
    await emit({ type: 'done', sessionId: 'chat-1', messageId: 'a1' });
    const box = host.querySelector<HTMLElement>('.composer [contenteditable]')!;
    act(() => { box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-test-voice-send]')!.click(); });
    expect(sendChat).toHaveBeenCalledWith(expect.objectContaining({ text: 'Next' }));
    expect(capture.mock.calls).toEqual([['feature_used', { feature: 'prompt_reply', action: 'suggested', detail: 'chars_0' }]]);
  });

  it.each(['draft', 'suggestion'] as const)('does not report a queued %s when Incognito changes during the running check', async (source) => {
    const stored = { current: session() };
    const { bridge, emit } = await mountPane(stored, () => [summaryOf(stored.current)]);
    const capture = vi.fn(async () => null);
    const queue = vi.fn(async () => stored.current);
    let finishProbe!: (ids: string[]) => void;
    const probe = new Promise<string[]>((resolve) => { finishProbe = resolve; });
    const runningSessions = vi.fn(() => probe);
    Object.assign(bridge, { telemetryCapture: capture, queuePrompt: queue });
    await act(async () => { useStore.setState({ settings: { ...initial, telemetry: { enabled: true, installId: 'test' } } } as never); });
    await emit({ type: 'done', sessionId: 'chat-1', messageId: 'a1' });
    if (source === 'draft') {
      const box = host.querySelector<HTMLElement>('.composer [contenteditable]')!;
      act(() => {
        box.textContent = 'A follow-up';
        box.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    Object.assign(bridge, { runningSessions });
    const button = host.querySelector<HTMLButtonElement>(source === 'draft' ? '[data-composer-action="send"]' : '[data-follow-up-choices] button')!;
    await act(async () => { button.click(); });
    expect(runningSessions).toHaveBeenCalledOnce();
    expect(queue).not.toHaveBeenCalled();
    await act(async () => {
      stored.current = { ...stored.current, incognito: true };
      finishProbe(['chat-1']);
    });
    expect(queue).toHaveBeenCalledOnce();
    expect(capture).not.toHaveBeenCalled();
  });
});

describe('ChatPane at the end of a turn', () => {
  it('reads the transcript once, and suggestions use it', async () => {
    const stored = { current: session() };
    const { calls, emit } = await mountPane(stored, () => [summaryOf(stored.current)]);
    await emit({ type: 'done', sessionId: 'chat-1', messageId: 'a1' } as AgentEvent);
    console.log('RESULT turn end', JSON.stringify(calls));
    expect(calls.getSession).toBe(1);
    expect(calls.suggestReplies).toBe(1);
  });

  it('updates the record from the summary when only the record changed, and reads the transcript when it did not', async () => {
    const stored = { current: session() };
    let titled = 'Chat';
    const { calls, emit } = await mountPane(stored, () => [summaryOf({ ...stored.current, title: titled })]);
    titled = 'A fresh title';
    await emit({ type: 'session_meta', sessionId: 'chat-1' } as AgentEvent);
    console.log('RESULT session_meta same transcript', JSON.stringify(calls));
    expect(calls.getSession).toBe(0);
    expect(calls.listSessionSummaries).toBe(1);
    stored.current = session({ messages: [...stored.current.messages, { id: 'a2', role: 'assistant', content: 'more', createdAt: 1 }] });
    calls.getSession = 0;
    await emit({ type: 'session_meta', sessionId: 'chat-1' } as AgentEvent);
    console.log('RESULT session_meta new messages', JSON.stringify(calls));
    expect(calls.getSession).toBe(1);
  });

  it('reads the next wake time on watch events, not after every tool result', async () => {
    const stored = { current: session() };
    const { calls, emit } = await mountPane(stored, () => [summaryOf(stored.current)]);
    await emit({ type: 'text', sessionId: 'chat-1', delta: 'Working' } as AgentEvent);
    calls.nextAgentWatchAt = 0;
    for (let i = 0; i < 20; i++) {
      await emit({ type: 'tool_call', sessionId: 'chat-1', call: { id: `c${i}`, name: 'shell', input: {} } } as AgentEvent);
      await emit({ type: 'tool_result', sessionId: 'chat-1', result: { toolCallId: `c${i}`, output: '', isError: false } } as AgentEvent);
    }
    console.log('RESULT wake reads over 20 shell tool results', calls.nextAgentWatchAt);
    expect(calls.nextAgentWatchAt).toBe(0);
    await emit({ type: 'tool_call', sessionId: 'chat-1', call: { id: 'w', name: 'agent_watch', input: {} } } as AgentEvent);
    await emit({ type: 'tool_result', sessionId: 'chat-1', result: { toolCallId: 'w', output: '', isError: false } } as AgentEvent);
    expect(calls.nextAgentWatchAt).toBe(1);
  });

  it('shows no failure for a reply a new message interrupted, and still shows a real one', async () => {
    const stored = { current: session() };
    const { emit } = await mountPane(stored, () => [summaryOf(stored.current)]);
    const pushToast = vi.fn();
    useStore.setState({ pushToast } as never);
    await emit({ type: 'text', sessionId: 'chat-1', delta: 'Working' } as AgentEvent);
    await emit({ type: 'error', sessionId: 'chat-1', message: 'Stopped', interruptedByMessage: true });
    expect(host.querySelector('[data-notice-resume]')).toBeNull();
    expect(pushToast).not.toHaveBeenCalled();
    await emit({ type: 'text', sessionId: 'chat-1', delta: 'Working' } as AgentEvent);
    await emit({ type: 'error', sessionId: 'chat-1', message: 'HTTP 500' });
    expect(host.textContent).toContain('Reply failed');
    expect(pushToast).toHaveBeenCalledOnce();
  });
});
