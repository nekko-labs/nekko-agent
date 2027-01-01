import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, ChatMessage } from '@nekko-agent/shared';

const h = vi.hoisted(() => ({
  state: { settings: { voice: { enabled: true } } } as { settings: { voice: { enabled: boolean } } },
  storeSubs: new Set<(s: unknown) => void>(),
  segment: null as null | ((wav: number[]) => void),
  captureAbort: vi.fn(),
  messages: [] as unknown[],
  speak: vi.fn(async (_text: string, _signal: AbortSignal) => {}),
  dictationAbort: vi.fn(),
}));
vi.mock('./store.js', () => ({ useStore: { getState: () => h.state, subscribe: (fn: (s: unknown) => void) => { h.storeSubs.add(fn); return () => h.storeSubs.delete(fn); } } }));
vi.mock('./sessionCache.js', () => ({ loadSession: async () => ({ messages: [...h.messages] }) }));
vi.mock('./liveRuns.js', () => ({ onRunOrphaned: () => () => {} }));
vi.mock('./voiceActions.js', () => ({ voiceListener: { abort: h.dictationAbort } }));
vi.mock('./speakLocally.js', () => ({ speakLocally: h.speak }));
vi.mock('./voiceCapture.js', () => ({ startVoiceCapture: vi.fn(async (o: { onSegment: (wav: number[]) => void }) => { h.segment = o.onSegment; return { stop: vi.fn(), abort: h.captureAbort }; }) }));

import { startVoiceCapture } from './voiceCapture.js';
import { TALK_REPLY_MS, TALK_SILENCE_MS, talkReply, voiceTalk } from './voiceTalk.js';

const msg = (id: string, role: 'user' | 'assistant', content: string, patch = {}) => ({ id, role, content, createdAt: 0, ...patch }) as ChatMessage;
let agent: (e: AgentEvent) => void;
let lock: () => void;
let transcript: string;
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const phase = () => voiceTalk.snapshot().phase;
const done = () => agent({ type: 'done', sessionId: 's1', messageId: 'a' });

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  h.state.settings.voice.enabled = true;
  h.segment = null;
  h.messages = [msg('u0', 'user', 'earlier'), msg('a0', 'assistant', 'old reply')];
  transcript = 'Fix the bug';
  (globalThis as { window?: unknown }).window = { nekko: {
    onAgentEvent: (fn: typeof agent) => { agent = fn; return () => { agent = () => {}; }; },
    onVoiceLockStop: (fn: () => void) => { lock = fn; return () => {}; },
    voiceStatus: async () => ({ installed: true }),
    voiceTranscribe: async () => transcript,
  } };
});
afterEach(() => { voiceTalk.stop(); voiceTalk.dismissError(); vi.useRealTimers(); });

describe('Talk', () => {
  const send = vi.fn(async (text: string) => { h.messages.push(msg('u1', 'user', text)); return true; });
  const say = async () => { h.segment!([1]); await flush(); };

  it('listens, sends, reads the reply aloud with the microphone closed, then listens again', async () => {
    let read!: () => void;
    h.speak.mockImplementationOnce(() => new Promise<void>((r) => { read = r; }));
    void voiceTalk.start('s1', send); await flush();
    expect(h.dictationAbort).toHaveBeenCalled();
    expect(phase()).toBe('listening');
    await say();
    expect(send).toHaveBeenCalledWith('Fix the bug');
    expect(phase()).toBe('waiting');
    expect(h.captureAbort).toHaveBeenCalledTimes(1);
    h.messages.push(msg('a1', 'assistant', 'Looking.'), msg('a2', 'assistant', 'Fixed it.'));
    done(); await flush();
    expect(phase()).toBe('speaking');
    expect(h.speak.mock.calls[0][0]).toBe('Fixed it.');
    expect(startVoiceCapture).toHaveBeenCalledTimes(1);
    read(); await flush();
    expect(phase()).toBe('listening');
    expect(startVoiceCapture).toHaveBeenCalledTimes(2);
  });

  it('keeps listening through noise', async () => {
    transcript = '[BLANK_AUDIO]';
    void voiceTalk.start('s1', send); await flush();
    await say();
    expect(send).not.toHaveBeenCalled();
    expect(phase()).toBe('listening');
  });

  it('asks for setup, and opens no microphone, when dictation is off or has no engine', async () => {
    h.state.settings.voice.enabled = false;
    expect(await voiceTalk.start('s1', send)).toBe('setup');
    h.state.settings.voice.enabled = true;
    (window.nekko as { voiceStatus: unknown }).voiceStatus = async () => ({ installed: false });
    expect(await voiceTalk.start('s1', send)).toBe('setup');
    expect(startVoiceCapture).not.toHaveBeenCalled();
    expect(phase()).toBeNull();
  });

  it.each([
    ['the Stop button', () => voiceTalk.stop('s1')],
    ['a locked screen', () => lock()],
    ['voice turned off', () => { h.state.settings.voice.enabled = false; h.storeSubs.forEach((fn) => fn(h.state)); }],
  ])('%s closes the microphone and drops unsent speech', async (_name, end) => {
    void voiceTalk.start('s1', send); await flush();
    const late = h.segment!;
    end(); await flush();
    expect(h.captureAbort).toHaveBeenCalled();
    expect(voiceTalk.snapshot()).toMatchObject({ phase: null, error: '' });
    late([1]); await flush();
    expect(send).not.toHaveBeenCalled();
  });

  it('leaves another chat\'s conversation alone', async () => {
    void voiceTalk.start('s1', send); await flush();
    voiceTalk.stop('s2');
    expect(phase()).toBe('listening');
  });

  it('stops with a reason after silence, a slow reply, a refused send, a failure or a question', async () => {
    const ends = async (act: () => void | Promise<void>, sender = send) => {
      voiceTalk.dismissError();
      void voiceTalk.start('s1', sender); await flush();
      await act(); await flush();
      expect(phase()).toBeNull();
      expect(voiceTalk.snapshot().errorFor).toBe('s1');
      return voiceTalk.snapshot().error;
    };
    expect(await ends(() => { vi.advanceTimersByTime(TALK_SILENCE_MS); })).toContain('nothing was said');
    expect(await ends(async () => { await say(); vi.advanceTimersByTime(TALK_REPLY_MS); })).toContain('taking a while');
    expect(await ends(say, vi.fn(async () => false))).toContain('not sent');
    expect(await ends(async () => { await say(); agent({ type: 'error', sessionId: 's1', message: 'x' }); })).toContain('failed');
    expect(await ends(async () => { await say(); agent({ type: 'question', sessionId: 's1', request: {} as never }); })).toContain('needs your answer');
    expect(h.speak).not.toHaveBeenCalled();
  });
});

describe('talkReply', () => {
  const before = new Set(['u0', 'a0']);
  it('waits for the message itself, so another turn ending first is not read', () => {
    expect(talkReply([msg('a0', 'assistant', 'old'), msg('a1', 'assistant', 'Background work finished.')], before, 'hi')).toBeUndefined();
  });
  it('is the last thing written after it, or null when nothing was', () => {
    expect(talkReply([msg('u1', 'user', 'hi'), msg('a1', 'assistant', 'One'), msg('a2', 'assistant', ' ')], before, 'hi')?.id).toBe('a1');
    expect(talkReply([msg('u1', 'user', 'hi')], before, 'hi')).toBeNull();
  });
});
