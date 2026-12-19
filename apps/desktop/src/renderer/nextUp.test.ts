import { describe, expect, it } from 'vitest';
import type { PendingInput, SessionSummary } from '@nekko-agent/shared';
import { composeBrief, dueWords, fitText, notebookOps, needsYou, readNextUp, readNotebook, sortAssigned, sortTodos, unfinishedWork, waited, writeNotebook, NOTEBOOK_KEY, type AssignedItem, type Todo } from './nextUp.js';
import { loadWallState, toWallSetting, DEFAULT_WALL_STATE } from './commandWall.js';

const NOW = new Date(2026, 11, 18, 9, 0).getTime();
const chat = (id: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({ id, title: `Chat ${id}`, createdAt: NOW - 86400000, updatedAt: NOW - 3600000, messages: undefined, messageCount: 2, exchangeCount: 2, transcriptTokens: 0, stalled: false, prUrls: [], imageCount: 0, ...extra } as unknown as SessionSummary);
const question = (sessionId: string, askedAt: number, text = 'Keep the old price IDs?'): PendingInput => ({ sessionId, question: { callId: 'c', askedAt, questions: [{ id: 'q', header: 'Prices', question: text, options: [] }] } });

describe('needs you', () => {
  it('lists every waiting chat, the longest wait first, and leaves archived chats out', () => {
    const pending: Record<string, PendingInput> = {
      a: question('a', NOW - 5 * 60000),
      b: { sessionId: 'b', approval: { call: { id: 't', name: 'run_command', input: {} }, reason: 'Wants to run npm publish', severity: 'high', requestedAt: NOW - 42 * 60000 } },
      c: question('c', NOW - 90 * 60000),
    };
    const items = needsYou(pending, [chat('a'), chat('b'), chat('c', { archivedAt: NOW })], NOW);
    expect(items.map((i) => i.sessionId)).toEqual(['b', 'a']);
    expect(items[0]).toMatchObject({ kind: 'approval', ask: 'Wants to run npm publish', title: 'Chat b' });
    expect(items[1]).toMatchObject({ kind: 'question', ask: 'Keep the old price IDs?' });
  });
});

describe('unfinished work', () => {
  it('keeps stalled or failed chats from the last week that are not running, waiting, sub-agents or automations', () => {
    const sessions = [
      chat('stalled', { stalled: true }),
      chat('failed', { turnFailure: { message: 'boom' }, updatedAt: NOW - 600000 }),
      chat('running', { stalled: true }),
      chat('waiting', { stalled: true }),
      chat('child', { stalled: true, parentSessionId: 'x' }),
      chat('auto', { stalled: true, taskId: 't' }),
      chat('old', { stalled: true, updatedAt: NOW - 8 * 86400000 }),
      chat('fine'),
    ];
    const needs = needsYou({ waiting: question('waiting', NOW) }, sessions, NOW);
    const items = unfinishedWork(sessions, new Set(['running']), needs, NOW);
    expect(items.map((i) => i.sessionId)).toEqual(['failed', 'stalled']);
    expect(items[0].why).toBe('stopped on an error');
  });
});

describe('the brief', () => {
  it('names the longest wait first, links every name to its row, and counts each section in a pill', () => {
    const needs = needsYou({ a: question('a', NOW - 42 * 60000), b: question('b', NOW - 60000) }, [chat('a', { title: 'Billing migration' }), chat('b')], NOW);
    const todos: Todo[] = [{ id: 't1', text: 'Review pricing copy', done: false, createdAt: 1 }];
    const brief = composeBrief({ needs, unfinished: [], assigned: [{ source: 'linear', task: { id: 'L1', title: 'Fleet page empty state' } }], todos, now: NOW, name: 'Philip Ermish' });
    expect(brief.greeting).toBe('Good morning, Philip.');
    expect(brief.pills.map((p) => p.text)).toEqual(['2 waiting on you', '1 ticket yours', '1 to-do']);
    expect(brief.pills[0].to).toEqual({ section: 'needs' });
    const first = brief.paragraphs[0];
    expect(first[0]).toEqual({ text: 'Billing migration', to: { section: 'needs', id: 'a' } });
    expect(first.map((p) => typeof p === 'string' ? p : p.text).join('')).toBe('Billing migration has been waiting 42 minutes for an answer: Keep the old price IDs? One more agent is waiting too.');
    const yours = brief.paragraphs[1].map((p) => typeof p === 'string' ? p : p.text).join('');
    expect(yours).toBe('Yours: Fleet page empty state in Linear. On your list: Review pricing copy.');
    expect(brief.paragraphs[1]).toContainEqual({ text: 'Fleet page empty state', to: { section: 'assigned', id: 'linear:L1' } });
  });

  it('says plainly when nothing is waiting', () => {
    const brief = composeBrief({ needs: [], unfinished: [], assigned: [], todos: [], now: NOW });
    expect(brief.pills).toEqual([]);
    expect(brief.paragraphs).toEqual([['Nothing is waiting on you. Your agents are working or done, and your list is clear.']]);
  });

  it('reads waits in the largest whole unit', () => {
    expect(waited(60000)).toBe('1 minute');
    expect(waited(3 * 3600000)).toBe('3 hours');
    expect(waited(2 * 86400000)).toBe('2 days');
  });
});

describe('to-dos and notes', () => {
  it('round-trips through storage and drops damaged entries', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    writeNotebook(storage, { todos: [{ id: '1', text: 'a', done: false, createdAt: 1 }], notes: [{ id: 'n', text: 'hi', createdAt: 1, updatedAt: 2 }] });
    expect(readNotebook(storage).todos).toEqual([{ id: '1', text: 'a', done: false, createdAt: 1 }]);
    store.set(NOTEBOOK_KEY, JSON.stringify({ todos: [null, { id: 2 }, { id: 'ok', text: 'x' }], notes: 'nope' }));
    expect(readNotebook(storage)).toEqual({ todos: [{ id: 'ok', text: 'x', done: false, createdAt: 0 }], notes: [] });
    store.set(NOTEBOOK_KEY, '{broken');
    expect(readNotebook(storage)).toEqual({ todos: [], notes: [] });
  });

  it('sends only what changed, item by item, and drops what the engine would refuse', () => {
    const a: Todo = { id: 'a', text: 'Call Sam', done: false, createdAt: 1 };
    const b: Todo = { id: 'b', text: 'Ship it', done: false, createdAt: 2 };
    const note = { id: 'n', text: 'Ideas', createdAt: 1, updatedAt: 1 };
    const prev = { todos: [a, b], notes: [note] };
    expect(notebookOps(prev, prev)).toEqual([]);
    const next = { todos: [{ ...a, done: true, doneAt: 9 }, { id: 'c', text: 'New', done: false, createdAt: 3.6 }], notes: [] };
    expect(notebookOps(prev, next)).toEqual([
      { op: 'put', item: { kind: 'todo', id: 'a', text: 'Call Sam', done: true, createdAt: 1, doneAt: 9 } },
      { op: 'put', item: { kind: 'todo', id: 'c', text: 'New', done: false, createdAt: 4 } },
      { op: 'remove', kind: 'todo', id: 'b' },
      { op: 'remove', kind: 'note', id: 'n' },
    ]);
    // Emptied text removes it; a bad id never goes up.
    expect(notebookOps(prev, { todos: [{ ...a, text: '  ' }, b, { id: '../x', text: 'x', done: false, createdAt: 1 }], notes: [note] }))
      .toEqual([{ op: 'remove', kind: 'todo', id: 'a' }]);
  });

  it('cuts long text to the byte limit without splitting a character', () => {
    expect(fitText('short', 10)).toBe('short');
    expect(fitText('ねこねこ', 7)).toBe('ねこ');
    expect(new TextEncoder().encode(fitText('x'.repeat(30_000), 20_000)).length).toBe(20_000);
  });

  it('puts open to-dos first in the order added, then the newest done', () => {
    const todos: Todo[] = [
      { id: 'd1', text: '', done: true, createdAt: 1, doneAt: 5 },
      { id: 'o2', text: '', done: false, createdAt: 3 },
      { id: 'd2', text: '', done: true, createdAt: 2, doneAt: 9 },
      { id: 'o1', text: '', done: false, createdAt: 2 },
    ];
    expect(sortTodos(todos).map((t) => t.id)).toEqual(['o1', 'o2', 'd2', 'd1']);
  });
});

describe('panel preferences', () => {
  it('starts closed on the right on the brief, and reads back only valid values', () => {
    expect(readNextUp(undefined)).toEqual({ show: false, side: 'right', tab: 'brief' });
    expect(readNextUp({ show: true, side: 'top', tab: 'notes', hiddenSources: ['jira', 4] })).toEqual({ show: true, side: 'top', tab: 'notes', hiddenSources: ['jira'] });
    expect(readNextUp({ side: 'diagonal', tab: 'nope' })).toEqual({ show: false, side: 'right', tab: 'brief' });
  });

  it('is saved with the wall and read back', () => {
    const state = { ...DEFAULT_WALL_STATE, nextUp: { show: true, side: 'left' as const, tab: 'next' as const } };
    const restored = loadWallState(undefined, toWallSetting(state));
    expect(restored.nextUp).toEqual({ show: true, side: 'left', tab: 'next' });
  });
});

describe('due dates and write-back', () => {
  const ticket = (source: 'linear' | 'floop', id: string, due?: string): AssignedItem => ({ source, task: { id, title: `T ${id}`, ...(due ? { due } : {}) } });

  it('says a due day in words, from overdue to a date', () => {
    expect(dueWords('2026-12-17', NOW)).toEqual({ words: 'overdue', tone: 'overdue' });
    expect(dueWords('2026-12-18', NOW)).toEqual({ words: 'due today', tone: 'soon' });
    expect(dueWords('2026-12-19', NOW)).toEqual({ words: 'due tomorrow', tone: 'soon' });
    expect(dueWords('2026-12-22', NOW)).toEqual({ words: 'due Tuesday', tone: 'later' });
    expect(dueWords('2027-01-03', NOW)).toEqual({ words: 'due Jan 3', tone: 'later' });
    expect(dueWords('soon', NOW)).toBeUndefined();
  });

  it('puts the soonest due first and keeps undated tickets in the tool order', () => {
    const sorted = sortAssigned([ticket('linear', 'a'), ticket('linear', 'b', '2026-12-22'), ticket('floop', 'c'), ticket('floop', 'd', '2026-12-17')]);
    expect(sorted.map((t) => t.task.id)).toEqual(['d', 'b', 'a', 'c']);
  });

  it('names the most urgent ticket in the brief and counts what is overdue', () => {
    const assigned = sortAssigned([ticket('linear', 'a', '2026-12-18'), ticket('floop', 'b', '2026-12-16')]);
    const brief = composeBrief({ needs: [], unfinished: [], assigned, todos: [], now: NOW });
    expect(brief.pills[0]).toMatchObject({ text: '1 overdue', tone: 'attention' });
    expect(brief.paragraphs[0].map((p) => typeof p === 'string' ? p : p.text).join('')).toBe('Yours: T b, overdue, and 1 more ticket in Floop and Linear.');
    const one = composeBrief({ needs: [], unfinished: [], assigned: [ticket('linear', 'a', '2026-12-18')], todos: [], now: NOW });
    expect(one.paragraphs[0].map((p) => typeof p === 'string' ? p : p.text).join('')).toBe('Yours: T a in Linear, due today.');
  });

  it('keeps write-back only for tools Next up can update', () => {
    expect(readNextUp({ writeBack: ['linear', 'jira', 3, 'floop'] }).writeBack).toEqual(['linear', 'floop']);
    expect(readNextUp({ writeBack: [] }).writeBack).toBeUndefined();
  });
});
