import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OTHER_CHATS_MARK, SKILLS, type SessionSummary } from '@nekko-agent/shared';

const nekko = { pendingInput: vi.fn(async () => ({})), runningSessions: vi.fn(async () => ['busy']) };
vi.stubGlobal('window', Object.assign(globalThis.window ?? {}, { nekko }));
const { useStore } = await import('./store.js');
const { UNFINISHED_LIST_CAP, unfinishedList, withUnfinishedChats } = await import('./unfinishedReview.js');
const { unfinishedWork } = await import('./nextUp.js');

const now = Date.now();
const chat = (id: string, over: Partial<SessionSummary> = {}) => ({
  id, title: `Chat ${id}`, createdAt: now, updatedAt: now, messageCount: 2, exchangeCount: 2, transcriptTokens: 0, stalled: false, prUrls: [], imageCount: 0,
  replyFollowUps: [{ kind: 'unfinished', text: `Finish ${id}` }], ...over,
}) as unknown as SessionSummary;
const unfinished = SKILLS.find((s) => s.id === 'unfinished')!;
const plan = SKILLS.find((s) => s.id === 'plan')!;
const own = { id: 'me' } as never;

beforeEach(() => vi.clearAllMocks());

describe('/unfinished', () => {
  it('asks for a list to pick from, and to wait for the picks', () => {
    expect(unfinished.template).toContain('fenced code block whose language is choices');
    expect(unfinished.template).toContain('Do only those');
  });

  it('adds the chats to its own text only, without private, running or own chats', async () => {
    useStore.setState({ sessions: [chat('a', { firstUserText: 'Fix  the\nlogin', lastReplyText: 'Opened a PR.', prUrls: ['https://example.com/pull/7'] }),
      chat('me'), chat('busy'), chat('hidden', { incognito: true }), chat('run', { workflowRunId: 'w' })] });
    const [first, second] = await withUnfinishedChats([plan, unfinished], own);
    expect(first).toBe(plan);
    expect(second.template.startsWith(unfinished.template)).toBe(true);
    const list = second.template.slice(unfinished.template.length);
    expect(list).toContain('## Unfinished chats (1)');
    expect(list).toContain(OTHER_CHATS_MARK);
    expect(list).toContain('Asked: Fix the login\nOpen: Finish a\nLatest reply: Opened a PR.\nPull requests: https://example.com/pull/7');
    expect(list).not.toMatch(/Chat (me|busy|hidden|run)/);
  });

  it('leaves other prompts alone and reads nothing for them', async () => {
    const skills = [plan, { ...plan, id: 'custom:1', name: 'unfinished' }];
    expect(await withUnfinishedChats(skills, own)).toBe(skills);
    expect(nekko.pendingInput).not.toHaveBeenCalled();
  });

  it('gives no list to a chat that may not read others', async () => {
    useStore.setState({ sessions: [chat('a')] });
    for (const limit of [{ incognito: true }, { readOtherChats: false }, { executionMode: 'sandbox' }]) {
      const [s] = await withUnfinishedChats([unfinished], { id: 'me', ...limit } as never);
      expect(s.template).not.toContain('Chat a');
      expect(s.template).toContain('may not read my other chats');
    }
  });

  it('puts unfinished work before suggestions, stays under the cap and says what it left out', () => {
    const many = Array.from({ length: 200 }, (_, i) => chat(`n${i}`, { firstUserText: 'x'.repeat(400), updatedAt: now - 1000 - i }));
    const offer = chat('offer', { replyFollowUps: [{ kind: 'suggestion', text: 'Maybe' }], updatedAt: now });
    const all = [offer, ...many];
    const text = unfinishedList(unfinishedWork(all, new Set(), []), all);
    expect(text.length).toBeLessThan(UNFINISHED_LIST_CAP + 400);
    expect(text.indexOf('### Chat n0')).toBeGreaterThan(0);
    expect(text).not.toContain('Chat offer');
    expect(text).toMatch(/\d+ older chats are not shown/);
    expect(unfinishedList([], [])).toContain('no unfinished chats');
  });
});
