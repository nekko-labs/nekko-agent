import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PendingInput, PrInfo, SessionSummary } from '@nekko-agent/shared';

const store = vi.hoisted(() => ({
  state: {} as Record<string, any>,
  listeners: new Set<(s: Record<string, any>) => void>(),
}));
const drafts = vi.hoisted(() => new Map<string, { text: string; images: string[]; videos: string[] }>());
const capture = vi.hoisted(() => ({ onSegment: null as null | ((wav: number[]) => void), tail: [] as number[], stop: vi.fn(), abort: vi.fn() }));
const runs = vi.hoisted(() => ({ running: new Set<string>(), step: '' }));
vi.mock('./store.js', () => ({ useStore: { getState: () => store.state, setState: (patch: Record<string, any>) => { Object.assign(store.state, patch); }, subscribe: (fn: (s: Record<string, any>) => void) => { store.listeners.add(fn); return () => { store.listeners.delete(fn); }; } } }));
vi.mock('./composerDrafts.js', () => ({ loadDraft: (id: string) => drafts.get(id) ?? null, saveDraft: (id: string, d: { text: string; images: string[]; videos?: string[] }) => { drafts.set(id, { text: d.text, images: d.images, videos: d.videos ?? [] }); } }));
vi.mock('./liveRuns.js', () => ({ getLiveRun: (id: string) => (runs.running.has(id) ? {} : undefined), describeRun: () => runs.step }));
vi.mock('./components/PrCard.js', () => ({ runPrAction: vi.fn(async () => {}) }));
vi.mock('./displays.js', () => ({ displaysBridge: { go: vi.fn(async () => 'ok') } }));
vi.mock('./voiceCapture.js', () => ({
  startVoiceCapture: vi.fn(async (o: { onSegment: (wav: number[]) => void }) => {
    capture.onSegment = o.onSegment;
    return { stop: capture.stop.mockImplementation(() => capture.tail), abort: capture.abort };
  }),
}));

import type { VoiceIntent } from './voiceCommands.js';
import { PENDING_TTL_MS, WAKE_CARRY_MS, pickChat, runVoiceIntent, shipAction, statusLine, voiceComposer, voiceListener, type VoiceTarget } from './voiceActions.js';
import { runPrAction } from './components/PrCard.js';
import { startVoiceCapture } from './voiceCapture.js';

const pr = (patch: Partial<PrInfo> = {}): PrInfo => ({ url: 'https://github.com/o/r/pull/7', owner: 'o', repo: 'r', number: 7, title: 'T', state: 'open', isDraft: false, additions: 0, deletions: 0, changedFiles: 0, checks: 'passing', source: 'gh', ...patch });
const question = { sessionId: 's1', question: { callId: 'call1', questions: [{ id: 'q1', header: 'Scope', question: 'Which way?', options: [] }], askedAt: 1 } } as unknown as PendingInput;
const goAheadAnswer = [{ questionId: 'q1', labels: [], note: 'Go ahead and build it.' }];
const chat = (id: string, title: string, patch: Partial<SessionSummary> = {}) => ({ id, title, updatedAt: Number(id.replace(/\D/g, '')) || 0, ...patch }) as SessionSummary;

describe('shipAction', () => {
  it('merges an open PR when no question is waiting, running or not', () => {
    expect(shipAction({ prs: [pr()], running: false })).toBe('merge');
    expect(shipAction({ prs: [pr({ state: 'merged' }), pr()], running: true })).toBe('merge');
  });
  it('asks which when there is an open PR and a question waiting', () => {
    expect(shipAction({ prs: [pr()], running: false, pending: question })).toBe('ask');
  });
  it('tells it to go ahead with no PR when idle or waiting on a question', () => {
    expect(shipAction({ prs: [], running: false })).toBe('go-ahead');
    expect(shipAction({ prs: [], running: true, pending: question })).toBe('go-ahead');
  });
  it('is still working when running with no PR', () => {
    expect(shipAction({ prs: [], running: true })).toBe('still-working');
  });
  it('has nothing to ship when every PR is already merged or closed', () => {
    expect(shipAction({ prs: [pr({ state: 'merged' }), pr({ state: 'closed' })], running: false })).toBe('nothing');
  });
});

describe('pickChat', () => {
  const sessions = [chat('c1', 'Fix login bug'), chat('c2', 'Login page redesign'), chat('c3', 'Billing export'), chat('c4', 'Old login', { archivedAt: 5 } as Partial<SessionSummary>)];
  it('opens the one match', () => {
    expect(pickChat(sessions, 'billing')).toEqual({ open: 'c3' });
  });
  it('offers every match when there are several, never archived chats', () => {
    const result = pickChat(sessions, 'login');
    expect('choose' in result && result.choose.map(s => s.id).sort()).toEqual(['c1', 'c2']);
  });
  it('offers nothing when nothing matches', () => {
    expect(pickChat(sessions, 'kubernetes')).toEqual({ choose: [] });
  });
});

describe('statusLine', () => {
  it('names the lane and the current step', () => {
    expect(statusLine({ title: 'Auth', running: true, step: 'Running tests', watchingPr: false })).toBe('Auth: Working, Running tests');
  });
  it('says Watching PR when idle with watches, and nothing more without', () => {
    expect(statusLine({ title: 'Auth', running: false, step: '', watchingPr: true })).toBe('Auth: Idle, Watching PR');
    expect(statusLine({ title: 'Auth', running: false, step: '', watchingPr: false })).toBe('Auth: Idle');
    expect(statusLine({ title: 'Auth', running: true, pending: question, step: '', watchingPr: false })).toBe('Auth: Needs you');
  });
});

function target(sessionId = 's1', result = { erased: true, sent: true }): VoiceTarget & { text: string[]; calls: string[] } {
  const t = { sessionId, text: [] as string[], calls: [] as string[] } as VoiceTarget & { text: string[]; calls: string[] };
  t.onText = (x: string, sentence?: boolean) => { t.text.push(x); t.calls.push(sentence ? 'sentence' : 'text'); };
  t.onErase = () => { t.calls.push('erase'); return result.erased; };
  t.onEdit = () => { t.calls.push('edit'); return result.erased; };
  t.onClear = () => { t.calls.push('clear'); };
  t.onSend = async () => { t.calls.push('send'); return result.sent; };
  return t;
}

let nekko: Record<string, any>;
beforeEach(() => {
  runs.running.clear(); runs.step = ''; drafts.clear();
  store.state = {
    activeSessionId: 's1',
    sessions: [chat('s1', 'Auth'), chat('s2', 'Billing')],
    prsBySession: {} as Record<string, PrInfo[]>,
    settings: { voice: { enabled: true, commandsEnabled: true } },
    pushToast: vi.fn(), newChat: vi.fn(async () => {}), archiveChat: vi.fn(async () => {}), setView: vi.fn(), openChatPane: vi.fn(),
  };
  let stop: (() => void) | null = null;
  nekko = {
    pendingInput: vi.fn(async () => ({})),
    voiceStatus: vi.fn(async () => ({ installed: true })),
    voiceTranscribe: vi.fn(async () => ''),
    openPath: vi.fn(async () => {}),
    answerQuestion: vi.fn(async () => {}),
    onVoiceLockStop: vi.fn((cb: () => void) => { stop = cb; return () => { stop = null; }; }),
    fireVoiceStop: () => stop?.(),
  };
  vi.stubGlobal('window', { nekko, setTimeout, clearTimeout });
});
afterEach(() => { voiceListener.abort(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); capture.tail = []; });

describe('runVoiceIntent', () => {
  it('erases, clears and sends without a confirm, with a toast each', async () => {
    const t = target();
    for (const kind of ['erase', 'clear', 'send'] as const) expect(await runVoiceIntent({ kind }, t, null)).toBeNull();
    expect(t.calls).toEqual(['erase', 'clear', 'send']);
    expect(store.state.pushToast.mock.calls).toEqual([['success', 'Erased'], ['success', 'Cleared'], ['success', 'Sent']]);
  });
  describe('saved commands and translation', () => {
    const asked = async (intent: VoiceIntent, t: VoiceTarget) => (await runVoiceIntent(intent, t, null))!;
    beforeEach(() => {
      nekko.updateSettings = vi.fn(async (patch: any) => ({ ...store.state.settings, ...patch }));
      nekko.setSessionOptions = vi.fn(async (id: string, patch: any) => ({ id, ...patch }));
    });
    it('asks for the phrase, asks again for one that is taken, and saves only after a yes', async () => {
      const t = { ...target(), lastWords: () => 'Post the standup notes' };
      const first = await asked({ kind: 'add-command' }, t);
      expect(first).toMatchObject({ kind: 'ask', message: 'What do you want to say for “Post the standup notes”?' });
      const again = await runVoiceIntent({ kind: 'dictation', text: 'Send it.' }, t, first);
      expect(again).toMatchObject({ kind: 'ask', message: '“Send it” is taken or too long. What else do you want to say?' });
      const confirm = await runVoiceIntent({ kind: 'dictation', text: 'Nekko, standup.' }, t, again);
      expect(confirm).toMatchObject({ kind: 'confirm', message: "“Nekko, standup” will send “Post the standup notes”. Say 'Nekko, yes' or tap Confirm." });
      expect(t.text).toEqual([]);
      expect(nekko.updateSettings).not.toHaveBeenCalled();
      expect(await runVoiceIntent({ kind: 'yes' }, t, confirm)).toBeNull();
      expect(store.state.settings.voice).toEqual({ enabled: true, commandsEnabled: true, commands: [{ id: expect.any(String), say: 'standup', text: 'Post the standup notes' }] });
    });
    it('replaces the command with the same phrase', async () => {
      store.state.settings.voice.commands = [{ id: 'a', say: 'standup', text: 'Old' }, { id: 'b', say: 'notes', text: 'Notes' }];
      const pending = await asked({ kind: 'add-command', say: 'Standup', text: 'New' }, target());
      expect(pending.message).toContain('Replace “Nekko, standup”? It will send “New”.');
      await runVoiceIntent({ kind: 'yes' }, target(), pending);
      expect(store.state.settings.voice.commands).toEqual([{ id: 'b', say: 'notes', text: 'Notes' }, { id: 'a', say: 'standup', text: 'New' }]);
    });
    it('needs words for "this"', async () => {
      expect(await runVoiceIntent({ kind: 'add-command' }, { ...target(), lastWords: () => ' ' }, null)).toBeNull();
      expect(store.state.pushToast).toHaveBeenCalledWith('info', 'Write what it should send first, then add the command.');
    });
    it('sends what a saved command holds', async () => {
      store.state.settings.voice.commands = [{ id: 'a', say: 'standup', text: 'Post the standup notes' }];
      const t = target();
      await runVoiceIntent({ kind: 'custom', id: 'a' }, t, null);
      expect(t.text).toEqual(['Post the standup notes']);
      expect(t.calls).toEqual(['sentence', 'send']);
    });
    it('turns translation on and off for the chat', async () => {
      store.state.settings.voice.language = 'en';
      const t = { ...target(), onSession: vi.fn() };
      await runVoiceIntent({ kind: 'translate', to: 'ja' }, t, null);
      expect(nekko.setSessionOptions).toHaveBeenLastCalledWith('s1', { interpret: { a: 'en', b: 'ja' } });
      expect(t.onSession).toHaveBeenCalledWith({ id: 's1', interpret: { a: 'en', b: 'ja' } });
      expect(store.state.pushToast).toHaveBeenLastCalledWith('success', 'Translating English ⇄ Japanese');
      await runVoiceIntent({ kind: 'translate', to: 'en' }, t, null);
      expect(nekko.setSessionOptions).toHaveBeenCalledTimes(1);
      await runVoiceIntent({ kind: 'stop-translating' }, t, null);
      expect(nekko.setSessionOptions).toHaveBeenLastCalledWith('s1', { interpret: null });
    });
  });
  it('types dictation and unknown commands', async () => {
    const t = target();
    await runVoiceIntent({ kind: 'dictation', text: 'hello' }, t, null);
    await runVoiceIntent({ kind: 'unknown', text: 'Nekko, juggle' }, t, null);
    expect(t.text).toEqual(['hello', 'Nekko, juggle']);
  });
  it('starts a new chat and opens pages and chats', async () => {
    const t = target();
    await runVoiceIntent({ kind: 'new-session' }, t, null);
    await runVoiceIntent({ kind: 'navigate', view: 'settings' }, t, null);
    await runVoiceIntent({ kind: 'open-chat', query: 'billing', text: 'Nekko, open billing' }, t, null);
    expect(store.state.newChat).toHaveBeenCalledOnce();
    expect(store.state.pushToast).toHaveBeenCalledWith('success', 'New chat');
    expect(store.state.setView).toHaveBeenCalledWith('settings');
    expect(store.state.pushToast).toHaveBeenCalledWith('success', 'Opened Settings');
    expect(store.state.openChatPane).toHaveBeenCalledWith('s2');
    expect(store.state.pushToast).toHaveBeenCalledWith('success', 'Opened Billing');
  });
  it('switches desktops with a toast', async () => {
    await runVoiceIntent({ kind: 'go', target: { kind: 'desktop', n: 2 } }, null, null);
    await runVoiceIntent({ kind: 'go', target: { kind: 'desktop', step: 1 } }, null, null);
    expect(store.state.pushToast.mock.calls).toEqual([['success', 'Switched to desktop 2'], ['success', 'Switched to the next desktop']]);
  });
  it('chat commands need a focused chat', async () => {
    for (const kind of ['erase', 'clear', 'send', 'ship', 'status', 'archive-session'] as const) expect(await runVoiceIntent({ kind }, null, null)).toBeNull();
    expect(store.state.pushToast.mock.calls.every(([kind, text]: string[]) => kind === 'error' && text === 'Open a chat first')).toBe(true);
    expect(store.state.pushToast).toHaveBeenCalledTimes(6);
    expect(store.state.archiveChat).not.toHaveBeenCalled();
  });
  it('confirms before archiving a chat; yes runs it, no drops it', async () => {
    const t = target();
    const pending = await runVoiceIntent({ kind: 'archive-session' }, t, null);
    expect(pending?.message).toMatch(/Say 'Nekko, yes' or tap Confirm\.$/);
    expect(store.state.archiveChat).not.toHaveBeenCalled();
    expect(await runVoiceIntent({ kind: 'no' }, t, pending)).toBeNull();
    expect(store.state.pushToast).toHaveBeenLastCalledWith('success', 'Cancelled');
    expect(store.state.archiveChat).not.toHaveBeenCalled();
    expect(await runVoiceIntent({ kind: 'yes' }, t, pending)).toBeNull();
    expect(store.state.archiveChat).toHaveBeenCalledWith('s1');
    expect(store.state.pushToast).toHaveBeenLastCalledWith('success', 'Archived Auth');
  });
  it('ship with an open PR confirms naming it, then merges through the PR action', async () => {
    store.state.prsBySession = { s1: [pr()] };
    const t = target();
    const pending = await runVoiceIntent({ kind: 'ship' }, t, null);
    expect(pending?.message).toBe("Merge o/r#7? Say 'Nekko, yes' or tap Confirm.");
    expect(runPrAction).not.toHaveBeenCalled();
    await runVoiceIntent({ kind: 'yes' }, t, pending);
    expect(store.state.pushToast).toHaveBeenCalledWith('success', 'Merging o/r#7');
    expect(runPrAction).toHaveBeenCalledWith('s1', pr().url, 'merge');
  });
  it('ship with an open PR and a question waiting asks which: merge or go ahead', async () => {
    store.state.prsBySession = { s1: [pr()] };
    nekko.pendingInput.mockResolvedValue({ s1: question });
    const t = target();
    const pending = await runVoiceIntent({ kind: 'ship' }, t, null);
    expect(pending?.kind).toBe('choose');
    expect(pending?.kind === 'choose' && pending.options.map(o => o.label)).toEqual(['Merge o/r#7', 'Go ahead']);
    expect(await runVoiceIntent({ kind: 'yes' }, t, pending)).toBe(pending);
    expect(await runVoiceIntent({ kind: 'pick', n: 2 }, t, pending)).toBeNull();
    // A turn blocked on a question is answered, not queued behind itself.
    expect(nekko.answerQuestion).toHaveBeenCalledWith('s1', 'call1', goAheadAnswer);
    expect(t.calls).toEqual([]);
    expect(runPrAction).not.toHaveBeenCalled();
    await runVoiceIntent({ kind: 'pick', n: 1 }, t, pending);
    expect(runPrAction).toHaveBeenCalledWith('s1', pr().url, 'merge');
  });
  it('ship with a stacked PR opens it on GitHub', async () => {
    store.state.prsBySession = { s1: [pr({ stack: { number: 1, size: 2 } })] };
    expect(await runVoiceIntent({ kind: 'ship' }, target(), null)).toBeNull();
    expect(nekko.openPath).toHaveBeenCalledWith(pr().url);
    expect(runPrAction).not.toHaveBeenCalled();
  });
  it('ship with no PR tells an idle agent to go ahead, and says when it is still working', async () => {
    const t = target();
    await runVoiceIntent({ kind: 'ship' }, t, null);
    expect(t.text).toEqual(['Go ahead and build it.']);
    expect(t.calls).toEqual(['sentence', 'send']);
    expect(store.state.pushToast).toHaveBeenLastCalledWith('success', 'Sent');
    runs.running.add('s1');
    await runVoiceIntent({ kind: 'ship' }, t, null);
    expect(store.state.pushToast).toHaveBeenLastCalledWith('success', "It's still working");
    store.state.prsBySession = { s1: [pr({ state: 'merged' })] };
    runs.running.clear();
    await runVoiceIntent({ kind: 'ship' }, t, null);
    expect(store.state.pushToast).toHaveBeenLastCalledWith('success', 'Nothing to ship');
  });
  it('ship with no PR and a question waiting answers it with "Go ahead"', async () => {
    nekko.pendingInput.mockResolvedValue({ s1: question });
    runs.running.add('s1');
    const t = target();
    await runVoiceIntent({ kind: 'ship' }, t, null);
    expect(nekko.answerQuestion).toHaveBeenCalledWith('s1', 'call1', goAheadAnswer);
    expect(t.calls).toEqual([]);
    expect(store.state.pushToast).toHaveBeenLastCalledWith('success', 'Sent');
  });
  it('toasts Erased and Sent only when something was erased or sent', async () => {
    const t = target('s1', { erased: false, sent: false });
    await runVoiceIntent({ kind: 'erase' }, t, null);
    await runVoiceIntent({ kind: 'send' }, t, null);
    await runVoiceIntent({ kind: 'ship' }, t, null);
    expect(t.calls).toEqual(['erase', 'send', 'sentence', 'send']);
    expect(store.state.pushToast).not.toHaveBeenCalled();
  });
  it('edits what is in the box, and types a change that names nothing there', async () => {
    const t = target();
    await runVoiceIntent({ kind: 'edit', op: 'delete', unit: 'word', n: 1 }, t, null);
    await runVoiceIntent({ kind: 'edit', op: 'replace', from: 'a', to: 'b', text: 'Nekko, change a to b' }, t, null);
    await runVoiceIntent({ kind: 'edit', op: 'restore' }, t, null);
    expect(store.state.pushToast.mock.calls.map((c: string[]) => c[1])).toEqual(['Deleted', 'Changed', 'Put back']);
    const none = target('s1', { erased: false, sent: true });
    await runVoiceIntent({ kind: 'edit', op: 'delete', unit: 'word', n: 1 }, none, null);
    await runVoiceIntent({ kind: 'edit', op: 'replace', from: 'a', to: 'b', text: 'Nekko, change a to b' }, none, null);
    expect(none.text).toEqual(['Nekko, change a to b']);
  });
  it('types an "open X" that matches no chat instead of dropping it', async () => {
    const t = target();
    expect(await runVoiceIntent({ kind: 'open-chat', query: 'kubernetes', text: 'Nekko, open kubernetes' }, t, null)).toBeNull();
    expect(t.text).toEqual(['Nekko, open kubernetes']);
    expect(store.state.openChatPane).not.toHaveBeenCalled();
  });
  it('status toasts the lane and current step', async () => {
    runs.running.add('s1'); runs.step = 'Editing auth.ts';
    await runVoiceIntent({ kind: 'status' }, target(), null);
    expect(store.state.pushToast).toHaveBeenCalledWith('success', 'Auth: Working, Editing auth.ts');
  });
  it('open-chat with several matches waits for a pick', async () => {
    store.state.sessions = [chat('s1', 'Login fix'), chat('s2', 'Login page')];
    const t = target();
    const pending = await runVoiceIntent({ kind: 'open-chat', query: 'login', text: 'Nekko, open login' }, t, null);
    expect(pending?.kind).toBe('choose');
    const label = pending?.kind === 'choose' ? pending.options[1].label : '';
    expect(await runVoiceIntent({ kind: 'pick', n: 2 }, t, pending)).toBeNull();
    expect(store.state.openChatPane).toHaveBeenCalledWith(store.state.sessions.find((s: SessionSummary) => s.title === label).id);
    expect(store.state.pushToast).toHaveBeenLastCalledWith('success', `Opened ${label}`);
  });
  it('a pending confirm survives dictation and ignores a pick', async () => {
    const t = target();
    const pending = await runVoiceIntent({ kind: 'archive-session' }, t, null);
    expect(await runVoiceIntent({ kind: 'dictation', text: 'hm' }, t, pending)).toBe(pending);
    expect(await runVoiceIntent({ kind: 'pick', n: 1 }, t, pending)).toBe(pending);
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe('voiceListener', () => {
  const flush = () => new Promise(r => setTimeout(r, 0));
  it.each(['abort', 'lock', 'voice-off'] as const)('drops in-flight and queued transcripts on %s, even after restarting', async reason => {
    const transcript = deferred<string>();
    const a = target('s1');
    const off = voiceListener.register('s1', () => a);
    nekko.voiceTranscribe.mockReturnValueOnce(transcript.promise).mockResolvedValue('New words.');
    await voiceListener.start('s1');
    const oldSegment = capture.onSegment!;
    oldSegment([1]); oldSegment([2]);
    await flush();
    expect(nekko.voiceTranscribe).toHaveBeenCalledTimes(1);
    if (reason === 'lock') nekko.fireVoiceStop();
    else if (reason === 'voice-off') {
      store.state.settings.voice.enabled = false;
      store.listeners.forEach(fn => fn(store.state));
      store.state.settings.voice.enabled = true;
    } else voiceListener.abort();
    await voiceListener.start('s1');
    oldSegment([3]);
    capture.onSegment!([4]);
    await flush();
    expect(nekko.voiceTranscribe).toHaveBeenCalledTimes(1);
    transcript.resolve('Old words. Nekko, send it.');
    await voiceListener.drain();
    expect(a.text).toEqual(['New words.']);
    expect(a.calls).toEqual(['text']);
    expect(nekko.voiceTranscribe.mock.calls).toEqual([[[1]], [[4]]]);
    expect(voiceListener.snapshot().heard).toBe('New words.');
    off();
  });
  it('ignores a stale transcription failure after abort', async () => {
    const transcript = deferred<string>();
    nekko.voiceTranscribe.mockReturnValueOnce(transcript.promise);
    await voiceListener.start('s1');
    capture.onSegment!([1]);
    await flush();
    voiceListener.abort();
    transcript.reject(new Error('old engine failure'));
    await voiceListener.drain();
    expect(store.state.pushToast).not.toHaveBeenCalled();
    expect(voiceListener.snapshot().error).toBe('');
  });
  it('does not let an aborted async command failure clear a newer confirmation', async () => {
    const command = deferred<void>();
    const a = target('s1');
    const off = voiceListener.register('s1', () => a);
    nekko.voiceTranscribe.mockResolvedValueOnce('Nekko, complete this session.');
    await voiceListener.start('s1');
    capture.onSegment!([1]);
    await voiceListener.drain();
    store.state.archiveChat.mockReturnValueOnce(command.promise);
    const answering = voiceListener.answer({ kind: 'yes' });
    voiceListener.abort();
    await voiceListener.start('s1');
    nekko.voiceTranscribe.mockResolvedValueOnce('Nekko, complete this session.');
    capture.onSegment!([2]);
    // Drain only the current queue: the older action is a tap, not queued audio.
    await voiceListener.drain();
    const pending = voiceListener.snapshot().pending;
    expect(pending?.kind).toBe('confirm');
    command.reject(new Error('old archive failed'));
    await answering;
    expect(voiceListener.snapshot().pending).toBe(pending);
    expect(store.state.pushToast).not.toHaveBeenCalledWith('error', 'old archive failed');
    off();
  });
  it('ordinary stop still applies an in-flight transcript and its send command', async () => {
    const transcript = deferred<string>();
    const a = target('s1');
    const off = voiceListener.register('s1', () => a);
    nekko.voiceTranscribe.mockReturnValueOnce(transcript.promise);
    await voiceListener.start('s1');
    capture.onSegment!([1]);
    const stopped = voiceListener.stop();
    transcript.resolve('Last words. Nekko, send it.');
    await stopped;
    expect(a.calls).toEqual(['text', 'send']);
    off();
  });
  describe('finish: Send while dictating', () => {
    const begin = async (tail: number[] = []) => {
      const a = target('s1');
      const off = voiceListener.register('s1', () => a);
      await voiceListener.start('s1');
      capture.tail = tail;
      return { a, off };
    };
    it('stops listening and resolves once the last words are in', async () => {
      const transcript = deferred<string>();
      const { a, off } = await begin([1]);
      nekko.voiceTranscribe.mockReturnValueOnce(transcript.promise);
      expect(voiceListener.dictatingIn('s1')).toBe(true);
      expect(voiceListener.dictatingIn('s2')).toBe(false);
      const finished = voiceListener.finish('s1');
      await flush();
      expect(voiceListener.snapshot()).toMatchObject({ listening: false, busy: 'transcribing' });
      transcript.resolve('The last words.');
      expect(await finished).toBe(true);
      expect(a.text).toEqual(['The last words.']);
      expect(voiceListener.dictatingIn('s1')).toBe(false);
      off();
    });
    it('processes the last words as an answer to the pending voice setup question', async () => {
      const transcript = deferred<string>();
      const { a, off } = await begin([1]);
      await voiceListener.answer({ kind: 'add-command', text: 'Post the standup notes' });
      expect(voiceListener.snapshot().pending?.kind).toBe('ask');
      nekko.voiceTranscribe.mockReturnValueOnce(transcript.promise);
      const finished = voiceListener.finish('s1');
      transcript.resolve('Standup.');
      expect(await finished).toBe(true);
      expect(a.text).toEqual([]);
      expect(voiceListener.snapshot().pending).toMatchObject({ kind: 'confirm', message: expect.stringContaining('“Nekko, standup”') });
      off();
    });
    it('waits for a piece already on its way after Stop was pressed', async () => {
      const transcript = deferred<string>();
      const { a, off } = await begin();
      nekko.voiceTranscribe.mockReturnValueOnce(transcript.promise);
      capture.onSegment!([1]);
      const stopped = voiceListener.stop();
      expect(voiceListener.dictatingIn('s1')).toBe(true);
      const finished = voiceListener.finish('s1');
      transcript.resolve('On its way.');
      expect(await finished).toBe(true);
      await stopped;
      expect(a.text).toEqual(['On its way.']);
      off();
    });
    it('starts again while the last words are turned into text, unless a Send is waiting for them', async () => {
      const first = deferred<string>();
      const { off } = await begin([1]);
      nekko.voiceTranscribe.mockReturnValueOnce(first.promise);
      const stopped = voiceListener.stop();
      await flush();
      await voiceListener.start('s1');
      expect(voiceListener.snapshot().listening).toBe(true);
      first.resolve('First.');
      await stopped;
      const last = deferred<string>();
      nekko.voiceTranscribe.mockReturnValueOnce(last.promise);
      const finished = voiceListener.finish('s1');
      await flush();
      expect(voiceListener.sendWaiting()).toBe(true);
      await voiceListener.start('s1');
      expect(voiceListener.snapshot().listening).toBe(false);
      last.resolve('Last.');
      expect(await finished).toBe(true);
      expect(voiceListener.sendWaiting()).toBe(false);
      off();
    });
    it('sends a new recording though one from before it failed late', async () => {
      const old = deferred<string>();
      const { a, off } = await begin([1]);
      nekko.voiceTranscribe.mockReturnValueOnce(old.promise);
      const stopped = voiceListener.stop();
      await flush();
      await voiceListener.start('s1');
      capture.tail = [2];
      nekko.voiceTranscribe.mockResolvedValueOnce('New words.');
      const finished = voiceListener.finish('s1');
      old.reject(new Error('engine down'));
      expect(await finished).toBe(true);
      await stopped;
      expect(a.text).toEqual(['New words.']);
      // Still said: those words are missing from the draft.
      expect(store.state.pushToast.mock.calls.filter((c: string[]) => c[0] === 'error')).toEqual([['error', 'Could not turn speech into text: engine down']]);
      off();
    });
    it('types the words but runs no command once the chat was left', async () => {
      const transcript = deferred<string>();
      const { a, off } = await begin([1]);
      nekko.voiceTranscribe.mockReturnValueOnce(transcript.promise);
      let there = true;
      const finished = voiceListener.finish('s1', () => there);
      await flush();
      there = false;
      transcript.resolve('The last words. Nekko, send it.');
      await finished;
      expect(a.text.join(' ')).toContain('The last words.');
      expect(a.text.join(' ')).not.toContain('send it');
      expect(a.calls).not.toContain('send');
      off();
    });
    it('keeps a "Nekko, ..." phrase that is no command once the chat was left', async () => {
      const transcript = deferred<string>();
      const { a, off } = await begin([1]);
      nekko.voiceTranscribe.mockReturnValueOnce(transcript.promise);
      let there = true;
      const finished = voiceListener.finish('s1', () => there);
      await flush();
      there = false;
      transcript.resolve('Nekko, purple elephants dance.');
      await finished;
      expect(a.text.join(' ')).toContain('purple elephants dance');
      off();
    });
    it('sends nothing for a spoken send when a segment after it is lost', async () => {
      const last = deferred<string>();
      const { a, off } = await begin([2]);
      const said = deferred<string>();
      nekko.voiceTranscribe.mockReturnValueOnce(said.promise).mockReturnValueOnce(last.promise);
      capture.onSegment!([1]);
      const finished = voiceListener.finish('s1');
      said.resolve('Fix it. Nekko, send it.');
      await flush(); await flush();
      expect(a.calls).not.toContain('send');
      last.reject(new Error('engine down'));
      expect(await finished).toBe(false);
      expect(a.calls).not.toContain('send');
      off();
    });
    it('says why and refuses when the last words were lost', async () => {
      const { off } = await begin([1]);
      nekko.voiceTranscribe.mockRejectedValueOnce(new Error('engine down'));
      expect(await voiceListener.finish('s1')).toBe(false);
      expect(store.state.pushToast.mock.calls.filter((c: string[]) => c[0] === 'error')).toEqual([['error', 'Not sent: some words could not be turned into text. engine down']]);
      off();
    });
    it('refuses when a lock drops the last words', async () => {
      const transcript = deferred<string>();
      const { a, off } = await begin([1]);
      nekko.voiceTranscribe.mockReturnValueOnce(transcript.promise);
      const finished = voiceListener.finish('s1');
      await flush();
      nekko.fireVoiceStop();
      transcript.resolve('Too late.');
      expect(await finished).toBe(false);
      expect(a.text).toEqual([]);
      off();
    });
    it('puts the last words in the chat that is sending, not the one opened meanwhile', async () => {
      const transcript = deferred<string>();
      const { a, off } = await begin([1]);
      const b = target('s2');
      const offB = voiceListener.register('s2', () => b);
      nekko.voiceTranscribe.mockReturnValueOnce(transcript.promise);
      const finished = voiceListener.finish('s1');
      await flush();
      store.state.activeSessionId = 's2';
      transcript.resolve('For the first chat.');
      await finished;
      expect(a.text).toEqual(['For the first chat.']);
      expect(b.text).toEqual([]);
      off(); offB();
    });
  });
  it.each(['abort', 'lock'] as const)('invalidates a stopped capture tail on %s, with no active capture', async reason => {
    const transcript = deferred<string>();
    const a = target('s1');
    const off = voiceListener.register('s1', () => a);
    nekko.voiceTranscribe.mockReturnValueOnce(transcript.promise);
    await voiceListener.start('s1');
    capture.tail = [1];
    const stopped = voiceListener.stop();
    await flush();
    if (reason === 'lock') nekko.fireVoiceStop(); else voiceListener.abort();
    transcript.resolve('Nekko, send it.');
    await stopped;
    expect(a.calls).toEqual([]);
    expect(voiceListener.snapshot().busy).toBeNull();
    off();
  });
  it('stops remaining intents and already-transcribed segments after an async command is aborted', async () => {
    const command = deferred<void>();
    const a = target('s1');
    const off = voiceListener.register('s1', () => a);
    store.state.newChat.mockReturnValueOnce(command.promise);
    nekko.voiceTranscribe.mockResolvedValueOnce('Nekko, new chat. Nekko, send it.').mockResolvedValueOnce('Queued words. Nekko, send it.');
    await voiceListener.start('s1');
    capture.onSegment!([1]); capture.onSegment!([2]);
    await flush();
    expect(store.state.newChat).toHaveBeenCalledOnce();
    expect(nekko.voiceTranscribe).toHaveBeenCalledTimes(2);
    voiceListener.abort();
    command.resolve();
    await voiceListener.drain();
    expect(a.calls).toEqual([]);
    expect(store.state.pushToast).not.toHaveBeenCalled();
    off();
  });
  it.each([false, true])('does not send or restore pending ship actions after abort (open PR: %s)', async openPr => {
    const pending = deferred<Record<string, PendingInput>>();
    const a = target('s1');
    const off = voiceListener.register('s1', () => a);
    if (openPr) store.state.prsBySession = { s1: [pr()] };
    nekko.pendingInput.mockReturnValueOnce(pending.promise);
    nekko.voiceTranscribe.mockResolvedValue('Nekko, ship it. Nekko, send it.');
    await voiceListener.start('s1');
    capture.onSegment!([1]);
    await flush();
    expect(nekko.pendingInput).toHaveBeenCalledOnce();
    voiceListener.abort();
    pending.resolve({ s1: question });
    await voiceListener.drain();
    expect(a.calls).toEqual([]);
    expect(nekko.answerQuestion).not.toHaveBeenCalled();
    expect(runPrAction).not.toHaveBeenCalled();
    expect(voiceListener.snapshot().pending).toBeNull();
    off();
  });
  it('does not open the microphone when an aborted status lookup resolves', async () => {
    const status = deferred<{ installed: boolean }>();
    nekko.voiceStatus.mockReturnValueOnce(status.promise);
    const starting = voiceListener.start('s1');
    voiceListener.abort();
    status.resolve({ installed: true });
    expect(await starting).toBe('failed');
    expect(startVoiceCapture).not.toHaveBeenCalled();
    expect(store.listeners.size).toBe(0);
  });
  it('aborts deferred startup without overwriting a newer capture', async () => {
    const local = deferred<Awaited<ReturnType<typeof startVoiceCapture>>>();
    const staleAbort = vi.fn();
    vi.mocked(startVoiceCapture).mockReturnValueOnce(local.promise);
    const starting = voiceListener.start('s1');
    await flush();
    voiceListener.abort();
    expect(await voiceListener.start('s2')).toBe('started');
    local.resolve({ stop: vi.fn(() => []), abort: staleAbort });
    expect(await starting).toBe('failed');
    expect(staleAbort).toHaveBeenCalledOnce();
    expect(voiceListener.snapshot()).toMatchObject({ listening: true, owner: 's2', busy: null });
    nekko.fireVoiceStop();
    expect(voiceListener.snapshot().listening).toBe(false);
    expect(store.listeners.size).toBe(0);
  });
  it('types dictation and runs a command from one segment, and keeps listening', async () => {
    const a = target('s1');
    const off = voiceListener.register('s1', () => a);
    nekko.voiceTranscribe.mockResolvedValue('Fix the bug. Nekko, send it.');
    expect(await voiceListener.start('s1')).toBe('started');
    capture.onSegment!([1]);
    await voiceListener.drain();
    expect(a.calls).toEqual(['text', 'send']);
    expect(a.text).toEqual(['Fix the bug.']);
    expect(voiceListener.snapshot().listening).toBe(true);
    expect(voiceListener.snapshot().heard).toBe('Fix the bug. Nekko, send it.');
    off();
  });
  it('runs a command the recognizer misspelled and writes the name as Nekko in anything it types', async () => {
    const a = target('s1');
    const off = voiceListener.register('s1', () => a);
    await voiceListener.start('s1');
    // What Apple's recognizer really returns for "Nekko, send it." and a phrase that is no command.
    nekko.voiceTranscribe.mockResolvedValue('Ask Neco to fix it. Necco, send it.');
    capture.onSegment!([1]);
    await voiceListener.drain();
    expect(a.text).toEqual(['Ask Nekko to fix it.']);
    expect(a.calls).toEqual(['text', 'send']);
    expect(voiceListener.snapshot().heard).toBe('Ask Nekko to fix it. Nekko, send it.');
    nekko.voiceTranscribe.mockResolvedValue('Neco, do a little dance.');
    capture.onSegment!([2]);
    await voiceListener.drain();
    expect(a.text).toEqual(['Ask Nekko to fix it.', 'Nekko, do a little dance.']);
    off();
  });
  it('sends text to the chat focused when the segment applies', async () => {
    const a = target('s1'); const b = target('s2');
    const offA = voiceListener.register('s1', () => a); const offB = voiceListener.register('s2', () => b);
    nekko.voiceTranscribe.mockResolvedValue('hello');
    await voiceListener.start('s1');
    store.state.activeSessionId = 's2';
    capture.onSegment!([1]);
    await voiceListener.drain();
    expect(b.text).toEqual(['hello']);
    store.state.activeSessionId = 'elsewhere';
    capture.onSegment!([2]);
    await voiceListener.drain();
    expect(a.text).toEqual(['hello']);
    // Chat commands never fall back to the capturing chat.
    nekko.voiceTranscribe.mockResolvedValue('Nekko, send it.');
    capture.onSegment!([3]);
    await voiceListener.drain();
    expect(a.calls).toEqual(['text']);
    expect(store.state.pushToast).toHaveBeenLastCalledWith('error', 'Open a chat first');
    offA(); offB();
  });
  it('words after "send it" start the next draft instead of riding along', async () => {
    let draft = '';
    const sent: string[] = [];
    const composer = { sessionId: 's1', ...voiceComposer({ get: () => draft, set: t => { draft = t; }, send: async t => { sent.push(t); return true; }, sent: () => {} }) };
    const off = voiceListener.register('s1', () => composer);
    nekko.voiceTranscribe.mockResolvedValue('Fix the bug. Nekko, send it. Then add tests.');
    await voiceListener.start('s1');
    capture.onSegment!([1]);
    await voiceListener.drain();
    expect(sent).toEqual(['Fix the bug.']);
    expect(draft).toBe('Then add tests.');
    off();
  });
  it('a send whose turn is still running does not hold up what is said next', async () => {
    // nekkod's chat:send resolves only when the turn ends; the voice send counts once the turn is admitted.
    let draft = '';
    let cleared = 0;
    const composer = { sessionId: 's1', ...voiceComposer({ get: () => draft, set: t => { draft = t; }, send: (_t, admitted) => { admitted(); return new Promise(() => {}); }, sent: () => { cleared++; } }) };
    const off = voiceListener.register('s1', () => composer);
    await voiceListener.start('s1');
    nekko.voiceTranscribe.mockResolvedValueOnce('Fix the bug. Nekko, send it.').mockResolvedValueOnce('Then add tests.').mockResolvedValueOnce('And docs.');
    capture.onSegment!([1]); capture.onSegment!([2]);
    await voiceListener.drain();
    expect(draft).toBe('Then add tests.');
    expect(cleared).toBe(1);
    expect(store.state.pushToast).toHaveBeenCalledWith('success', 'Sent');
    capture.tail = [3];
    await voiceListener.stop();
    expect(draft).toBe('Then add tests. And docs.');
    expect(voiceListener.snapshot().busy).toBeNull();
    off();
  });
  it('types everything when commands are off', async () => {
    const a = target('s1');
    const off = voiceListener.register('s1', () => a);
    store.state.settings.voice.commandsEnabled = false;
    nekko.voiceTranscribe.mockResolvedValue('Nekko, send it.');
    await voiceListener.start('s1');
    capture.onSegment!([1]);
    await voiceListener.drain();
    expect(a.calls).toEqual(['text']);
    off();
  });
  it('toggling off transcribes the tail; an abort drops it', async () => {
    const a = target('s1');
    const off = voiceListener.register('s1', () => a);
    nekko.voiceTranscribe.mockResolvedValue('last words');
    await voiceListener.start('s1');
    capture.tail = [9];
    await voiceListener.stop();
    expect(a.text).toEqual(['last words']);
    expect(voiceListener.snapshot().listening).toBe(false);
    await voiceListener.start('s1');
    voiceListener.abort();
    await voiceListener.drain();
    expect(a.text).toEqual(['last words']);
    expect(nekko.voiceTranscribe).toHaveBeenCalledTimes(1);
    off();
  });
  it('an empty tail is not transcribed', async () => {
    const off = voiceListener.register('s1', () => target('s1'));
    await voiceListener.start('s1');
    capture.tail = [];
    await voiceListener.stop();
    expect(nekko.voiceTranscribe).not.toHaveBeenCalled();
    off();
  });
  it('stops on lock or suspend', async () => {
    const off = voiceListener.register('s1', () => target('s1'));
    await voiceListener.start('s1');
    nekko.fireVoiceStop();
    expect(capture.abort).toHaveBeenCalled();
    expect(voiceListener.snapshot().listening).toBe(false);
    off();
  });
  it('keeps listening on a page with no chat: words wait in the owning chat\'s draft, chat commands need a chat', async () => {
    drafts.set('s1', { text: 'Started typing', images: ['img'], videos: [] });
    const off = voiceListener.register('s1', () => target('s1'));
    await voiceListener.start('s1');
    off();
    store.state.activeSessionId = null;
    await flush();
    expect(voiceListener.snapshot().listening).toBe(true);
    nekko.voiceTranscribe.mockResolvedValue('Then add tests. Nekko, send it. Nekko, open settings.');
    capture.onSegment!([1]);
    await voiceListener.drain();
    expect(drafts.get('s1')).toEqual({ text: 'Started typing Then add tests.', images: ['img'], videos: [] });
    expect(store.state.pushToast.mock.calls).toEqual([['success', 'Added to Auth draft'], ['error', 'Open a chat first'], ['success', 'Opened Settings']]);
    expect(store.state.setView).toHaveBeenCalledWith('settings');
    expect(voiceListener.snapshot().listening).toBe(true);
  });
  it('takes the next words as the answer, and hears a translating chat in both its languages', async () => {
    const t = { ...target('s1'), lastWords: () => 'Post the notes', interpret: { a: 'en', b: 'ja' } as const };
    voiceListener.register('s1', () => t);
    await voiceListener.start('s1');
    nekko.voiceTranscribe.mockResolvedValueOnce('Nekko, add a command for this.').mockResolvedValueOnce('Open settings.').mockResolvedValueOnce('Post notes.');
    for (const n of [1, 2, 3]) { capture.onSegment!([n]); await voiceListener.drain(); }
    expect(nekko.voiceTranscribe).toHaveBeenLastCalledWith([3], { a: 'en', b: 'ja' });
    expect(store.state.setView).not.toHaveBeenCalled();
    expect(t.text).toEqual([]);
    expect(voiceListener.snapshot().pending).toMatchObject({ kind: 'confirm', message: expect.stringContaining('“Nekko, post notes” will send “Post the notes”') });
  });
  it('stops when voice is turned off, even with no chat on screen', async () => {
    const off = voiceListener.register('s1', () => target('s1'));
    await voiceListener.start('s1');
    off();
    store.state.settings = { voice: { enabled: false } };
    store.listeners.forEach(fn => fn(store.state));
    expect(capture.abort).toHaveBeenCalled();
    expect(voiceListener.snapshot().listening).toBe(false);
  });
  it('catches a lock that happens while the microphone is opening', async () => {
    vi.mocked(startVoiceCapture).mockImplementationOnce(async () => { nekko.fireVoiceStop(); return { stop: capture.stop, abort: capture.abort }; });
    const off = voiceListener.register('s1', () => target('s1'));
    expect(await voiceListener.start('s1')).toBe('failed');
    expect(capture.abort).toHaveBeenCalled();
    expect(voiceListener.snapshot().listening).toBe(false);
    off();
  });
  it('keeps a segment spoken while the last one is still transcribing', async () => {
    let busy = false;
    nekko.voiceTranscribe.mockImplementation(async (w: number[]) => {
      if (busy) throw new Error('Voice transcription is already running.');
      busy = true;
      try { await new Promise(r => setTimeout(r, 10)); return w[0] === 1 ? 'First.' : 'Second.'; } finally { busy = false; }
    });
    const a = target('s1');
    const off = voiceListener.register('s1', () => a);
    await voiceListener.start('s1');
    capture.onSegment!([1]); capture.onSegment!([2]);
    await voiceListener.drain();
    expect(a.text).toEqual(['First.', 'Second.']);
    off();
  });
  it('says once when speech could not be turned into text', async () => {
    nekko.voiceTranscribe.mockRejectedValue(new Error('engine down'));
    const off = voiceListener.register('s1', () => target('s1'));
    await voiceListener.start('s1');
    capture.onSegment!([1]); capture.onSegment!([2]);
    await voiceListener.drain();
    expect(store.state.pushToast.mock.calls).toEqual([['error', 'Could not turn speech into text: engine down']]);
    off();
  });
  it('carries a wake word said alone into the next segment within 5 seconds', async () => {
    vi.useFakeTimers();
    const a = target('s1');
    const off = voiceListener.register('s1', () => a);
    await voiceListener.start('s1');
    for (const said of ['Fix it. Nekko.', 'Send it.']) {
      nekko.voiceTranscribe.mockResolvedValueOnce(said);
      capture.onSegment!([1]);
      await voiceListener.drain();
    }
    expect(a.text).toEqual(['Fix it.']);
    expect(a.calls).toEqual(['text', 'send']);
    nekko.voiceTranscribe.mockResolvedValueOnce('Nekko?');
    capture.onSegment!([1]);
    await voiceListener.drain();
    vi.advanceTimersByTime(WAKE_CARRY_MS + 1);
    nekko.voiceTranscribe.mockResolvedValueOnce('Send it.');
    capture.onSegment!([1]);
    await voiceListener.drain();
    expect(a.text).toEqual(['Fix it.', 'Send it.']);
    expect(a.calls).toEqual(['text', 'send', 'text']);
    off();
  });
  it('asks for setup when voice is off or not installed', async () => {
    store.state.settings.voice.enabled = false;
    expect(await voiceListener.start('s1')).toBe('setup');
    store.state.settings.voice.enabled = true;
    nekko.voiceStatus.mockResolvedValue({ installed: false });
    expect(await voiceListener.start('s1')).toBe('setup');
  });
  it('answers a pending confirm from a button tap', async () => {
    const a = target('s1');
    const off = voiceListener.register('s1', () => a);
    nekko.voiceTranscribe.mockResolvedValue('Nekko, complete this session.');
    await voiceListener.start('s1');
    capture.onSegment!([1]);
    await voiceListener.drain();
    expect(voiceListener.snapshot().pending?.kind).toBe('confirm');
    await voiceListener.answer({ kind: 'yes' });
    expect(store.state.archiveChat).toHaveBeenCalledWith('s1');
    expect(voiceListener.snapshot().pending).toBeNull();
    off();
  });
});

describe('voiceComposer', () => {
  function composer(draft: string, send: (text: string) => Promise<boolean> = async () => true) {
    const box = { draft, sent: [] as string[], cleared: 0 };
    const c = voiceComposer({ get: () => box.draft, set: t => { box.draft = t; }, send: async t => { box.sent.push(t); return send(t); }, sent: () => { box.cleared++; } });
    return { box, c };
  }
  it('puts back exactly the last spoken edit, and only while nothing changed since', () => {
    const { box, c } = composer('Fix the login bug');
    expect(c.onEdit({ op: 'delete', unit: 'word', n: 2 })).toBe(true);
    expect(box.draft).toBe('Fix the');
    expect(c.onEdit({ op: 'restore' })).toBe(true);
    expect(box.draft).toBe('Fix the login bug');
    expect(c.onEdit({ op: 'restore' })).toBe(false);
    c.onEdit({ op: 'delete', unit: 'word', n: 1 });
    c.onText('page');
    expect(c.onEdit({ op: 'restore' })).toBe(false);
    expect(box.draft).toBe('Fix the login page');
  });
  it('puts back what erase and clear took', () => {
    const { box, c } = composer('typed');
    c.onText('one.');
    c.onErase();
    expect(c.onEdit({ op: 'restore' })).toBe(true);
    expect(box.draft).toBe('typed one.');
    c.onClear();
    expect(c.onEdit({ op: 'restore' })).toBe(true);
    expect(box.draft).toBe('typed one.');
  });
  it('erases exactly the last dictated piece, once', () => {
    const { box, c } = composer('typed');
    c.onText('one.'); c.onText('two.');
    expect(c.onErase()).toBe(true);
    expect(box.draft).toBe('typed one.');
    expect(c.onErase()).toBe(false);
    expect(box.draft).toBe('typed one.');
    c.onClear();
    expect(box.draft).toBe('');
  });
  it('starts "Go ahead and build it." as its own sentence', () => {
    const { box, c } = composer('fix the header ');
    c.onText('Go ahead and build it.', true);
    expect(box.draft).toBe('fix the header. Go ahead and build it.');
    const done = composer('Fix the header.');
    done.c.onText('Go ahead and build it.', true);
    expect(done.box.draft).toBe('Fix the header. Go ahead and build it.');
  });
  it('a refused send puts the text back, ahead of words dictated meanwhile, and keeps the attachments', async () => {
    let refuse!: (ok: boolean) => void;
    const { box, c } = composer('Fix the bug.', () => new Promise(r => { refuse = r; }));
    const sending = c.onSend();
    c.onText('Then add tests.');
    refuse(false);
    expect(await sending).toBe(false);
    expect(box.draft).toBe('Fix the bug. Then add tests.');
    expect(box.cleared).toBe(0);
  });
  it('a send that throws is a refused send', async () => {
    const { box, c } = composer('Fix the bug.', async () => { throw new Error('offline'); });
    expect(await c.onSend()).toBe(false);
    expect(box.draft).toBe('Fix the bug.');
  });
  it('a turn that fails after it was admitted does not paste the text back', async () => {
    let draft = 'Fix the bug.';
    let cleared = 0;
    let fail!: (e: Error) => void;
    const c = voiceComposer({ get: () => draft, set: t => { draft = t; }, send: (_t, admitted) => { admitted(); return new Promise((_r, reject) => { fail = reject; }); }, sent: () => { cleared++; } });
    expect(await c.onSend()).toBe(true);
    c.onText('Then add tests.');
    fail(new Error('model crashed'));
    await new Promise(r => setTimeout(r, 0));
    expect(draft).toBe('Then add tests.');
    expect(cleared).toBe(1);
  });
  it('a sent draft clears the attachments; an empty draft is not sent', async () => {
    const { box, c } = composer('Fix the bug.');
    expect(await c.onSend()).toBe(true);
    expect(box).toEqual({ draft: '', sent: ['Fix the bug.'], cleared: 1 });
    expect(await c.onSend()).toBe(false);
    expect(box.sent).toEqual(['Fix the bug.']);
  });
});

describe('pending confirms', () => {
  async function confirmPending(text = 'Nekko, complete this session.') {
    const a = target('s1');
    const off = voiceListener.register('s1', () => a);
    nekko.voiceTranscribe.mockResolvedValue(text);
    await voiceListener.start('s1');
    capture.onSegment!([1]);
    await voiceListener.drain();
    expect(voiceListener.snapshot().pending?.kind).toBe('confirm');
    return off;
  }
  it('expire after a minute, so a late "Nekko, yes" does nothing', async () => {
    vi.useFakeTimers();
    const off = await confirmPending();
    vi.advanceTimersByTime(PENDING_TTL_MS - 1);
    expect(voiceListener.snapshot().pending).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(voiceListener.snapshot().pending).toBeNull();
    await voiceListener.answer({ kind: 'yes' });
    expect(store.state.archiveChat).not.toHaveBeenCalled();
    off();
  });
  it('keep their clock while the user keeps talking', async () => {
    vi.useFakeTimers();
    const off = await confirmPending();
    vi.advanceTimersByTime(PENDING_TTL_MS / 2);
    nekko.voiceTranscribe.mockResolvedValue('Some more words. Nekko, how is it going?');
    capture.onSegment!([2]);
    await voiceListener.drain();
    await voiceListener.answer({ kind: 'pick', n: 1 });
    expect(voiceListener.snapshot().pending).not.toBeNull();
    vi.advanceTimersByTime(PENDING_TTL_MS / 2);
    expect(voiceListener.snapshot().pending).toBeNull();
    await voiceListener.answer({ kind: 'yes' });
    expect(store.state.archiveChat).not.toHaveBeenCalled();
    off();
  });
  it('are cleared when listening is toggled off or aborted', async () => {
    let off = await confirmPending();
    await voiceListener.stop();
    expect(voiceListener.snapshot().pending).toBeNull();
    off();
    off = await confirmPending();
    voiceListener.abort();
    expect(voiceListener.snapshot().pending).toBeNull();
    off();
  });
  it('are cleared when the confirmed action fails', async () => {
    store.state.archiveChat.mockRejectedValueOnce(new Error('engine said no'));
    const off = await confirmPending();
    await voiceListener.answer({ kind: 'yes' });
    expect(store.state.pushToast).toHaveBeenLastCalledWith('error', 'engine said no');
    expect(voiceListener.snapshot().pending).toBeNull();
    off();
  });
});
