import { describe, expect, it } from 'vitest';
import type { ChatMessage, Session } from './chat.js';
import cases from './session-summary-follow-ups.fixtures.json';
import { latestReplyMark, summarizeSession, summarizeSessionWithReplyFollowUps } from './session-summary.js';

const msg = (id: string, role: ChatMessage['role'], content: string, extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id, role, content, createdAt: Number(id.slice(1)), ...extra });

const chat = (data: object) => ({ id: 's', title: 't', createdAt: 0, updatedAt: 0, providerId: 'p', modelId: 'm', ...data }) as Session;

describe('local reply follow-ups', () => {
  it.each(cases)('$name', ({ session, expected }) => {
    const input = chat(session);
    expect(summarizeSession(input)).not.toHaveProperty('replyFollowUps');
    const summary = summarizeSessionWithReplyFollowUps(input);
    if (expected) expect(summary.replyFollowUps).toEqual(expected);
    else expect(summary).not.toHaveProperty('replyFollowUps');
  });

  it('caps an item without cutting a surrogate pair', () => {
    const prefix = 'a'.repeat(119);
    const summary = summarizeSessionWithReplyFollowUps(chat({ messages: [msg('a1', 'assistant', `Next step: ${prefix}🙂 extra`)] }));
    expect(summary.replyFollowUps).toEqual([{ kind: 'suggestion', text: `${prefix}…` }]);
  });
});

describe('latestReplyMark', () => {
  it('is the newest reply that said something, by id and time only', () => {
    const history = [
      msg('u1', 'user', 'first ask'),
      msg('a2', 'assistant', 'the answer'),
      msg('u3', 'user', 'thanks'),
    ];
    expect(latestReplyMark(history)).toEqual({ id: 'a2', at: 2 });
  });

  it('skips replies that only called tools, and tool output', () => {
    const history = [
      msg('a1', 'assistant', 'done'),
      msg('a2', 'assistant', '  ', { toolCalls: [{ id: 't', name: 'bash', input: {} }] }),
      msg('t3', 'tool', 'output'),
    ];
    expect(latestReplyMark(history)?.id).toBe('a1');
  });

  it('counts a generated picture as a reply and marks a cut-off one', () => {
    const picture = msg('a1', 'assistant', '', { images: ['data:,'], generated: { width: 1, height: 1, seed: 1 } } as Partial<ChatMessage>);
    expect(latestReplyMark([picture])?.id).toBe('a1');
    expect(latestReplyMark([msg('a1', 'assistant', 'half', { interrupted: true })])).toEqual({ id: 'a1', at: 1, interrupted: true });
  });

  it('is absent for a chat with no reply yet, and the summary carries no turn text', () => {
    expect(latestReplyMark([msg('u1', 'user', 'hi')])).toBeUndefined();
    const session = { id: 's', title: 't', createdAt: 0, updatedAt: 0, providerId: 'p', modelId: 'm', messages: [msg('u1', 'user', 'hi')] } as unknown as Session;
    const summary = summarizeSession(session);
    expect('latestReply' in summary).toBe(false);
    expect('recentTurns' in summary).toBe(false);
  });
});
