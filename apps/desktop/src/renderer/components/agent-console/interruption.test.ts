import { CHATGPT_SIGN_IN_REQUIRED, isChatGptSignInRequired } from '../providers/chatGptSignIn.js';
import { describe, expect, it, test } from 'vitest';
import type { ProviderConfig } from '@nekko-agent/shared';
import { describeInterruption, formatResetTime, shouldShowPersistedInterruption, reconcileInterruptionNotice, savedTurnFailure, subagentResumeRequest, PERSISTED_INTERRUPTION, usageLimitToastContext } from './interruption.js';

describe('usageLimitToastContext', () => {
  const message = "You've hit your 5-hour limit · resets 2:10pm (Asia/Tokyo) · out of usage credits";
  const event = { type: 'error', message, sessionId: 'chat' } as const;
  const at = 1_000;
  const providers: ProviderConfig[] = [
    { id: 'chatgpt', kind: 'chatgpt', label: 'ChatGPT (subscription) · Work', baseUrl: '', enabled: true },
    { id: 'claude', kind: 'claude-code', label: 'Claude subscription', baseUrl: '', enabled: true,
      account: { signedIn: true, email: 'fixture@example.com', scope: 'organization', name: 'Acme', plan: 'team' } },
  ];

  it('names only the provider attached to the failed turn, including a known Claude plan', () => {
    expect(usageLimitToastContext({ ...event, providerId: 'claude' }, providers, at))
      .toEqual({ at, providerId: 'claude', label: 'Claude · Acme · Team' });
    expect(usageLimitToastContext({ ...event, providerId: 'chatgpt' }, providers, at))
      .toEqual({ at, providerId: 'chatgpt', label: 'ChatGPT (subscription) · Work' });
  });

  it('does not guess on older hosts, missing providers, or unrelated errors', () => {
    expect(usageLimitToastContext(event, providers, at)).toEqual({ at });
    expect(usageLimitToastContext({ ...event, providerId: 'gone' }, providers, at)).toEqual({ at, providerId: 'gone' });
    expect(usageLimitToastContext({ ...event, message: 'Context window limit reached' }, providers, at)).toBeUndefined();
  });
});

describe('subagentResumeRequest', () => {
  it('names the subagent and why it stopped, and asks the parent to resume it', () => {
    expect(subagentResumeRequest(' Part B ', "You've hit your 5-hour limit ")).toBe(
      'The subagent "Part B" stopped before it finished: You\'ve hit your 5-hour limit\n\nResume it so it carries on from where it stopped.',
    );
    expect(subagentResumeRequest(undefined, 'It broke')).toMatch(/^A subagent stopped before it finished: It broke/);
  });
});

describe('describeInterruption', () => {
  it('treats an intentional stop as a pause, not an error', () => {
    expect(describeInterruption('Stopped', true)).toMatchObject({
      paused: true,
      title: 'Reply paused',
      reason: 'You stopped this reply.',
    });
    expect(describeInterruption('Stopped', true).detail).toContain('Continue picks up from here');
    expect(describeInterruption('Stopped', false).detail).toContain('Continue sends your message again');
  });

  it('continues a reply nothing went wrong with, and retries a failed one', () => {
    expect(describeInterruption('Stopped', true).continues).toBe(true);
    expect(describeInterruption(PERSISTED_INTERRUPTION, true).continues).toBe(true);
    expect(describeInterruption('HTTP 500', true)).toMatchObject({ continues: false });
    expect(describeInterruption('HTTP 500', true).detail).toContain('Retry picks up from here');
  });

  it('names a context overflow as out of context, in the paused colour, and says it carries on', () => {
    const result = describeInterruption("openai 400: This model's maximum context length is 8192 tokens", true);
    expect(result).toMatchObject({ paused: true, title: 'Out of context' });
    expect(result.reason).toContain('compacts it and carries on');
    expect(describeInterruption('429 rate limit: too many tokens per min', true).title).toBe('Reply failed');
  });

  it('names a refused sign-in as expired, still a failure, so the notice can offer Sign in again', () => {
    const expired = describeInterruption('chatgpt 401: { "error": { "message": "Provided authentication token is expired. Please try signing in again.", "code": "token_expired" } }', true);
    expect(expired).toMatchObject({ paused: false, signInExpired: true, title: 'Sign-in expired' });
    expect(describeInterruption('openai 401: Incorrect API key provided (invalid_api_key)', true).signInExpired).toBe(true);
    expect(describeInterruption('Rate limit exceeded', true).signInExpired).toBe(false);
    expect(describeInterruption('Stopped', true).signInExpired).toBe(false);
    // 4010 tokens is not a 401.
    expect(describeInterruption('openai 400: 4010 tokens over', true).signInExpired).toBe(false);
  });

  it('reads a signed-out Claude Code as a sign-in to fix, not a failed reply (#3782)', () => {
    const harness = 'Claude Code is not signed in. Open a terminal, run `claude` and sign in with /login, then send your message again.';
    const notice = describeInterruption(harness, false, 'Claude Code');
    expect(notice).toMatchObject({ paused: false, signInExpired: true, title: 'Sign-in expired' });
    expect(notice.reason).toBe('Claude Code is signed out, or its sign-in expired. Sign in again, then retry.');
    // The button does what the raw message told the user to do by hand.
    expect(notice.detail).not.toContain('/login');
    expect(describeInterruption('Not logged in · Please run /login', true).signInExpired).toBe(true);
    expect(describeInterruption('Claude Code request failed: authentication_failed', true).signInExpired).toBe(true);
    expect(describeInterruption('git push rejected: commits must be signed', true).signInExpired).toBe(false);
  });

  it('explains terminated without inventing a cause or calling it a pause', () => {
    const result = describeInterruption('terminated', true);
    expect(result.paused).toBe(false);
    expect(result.title).toBe('Reply failed');
    expect(result.detail).toContain('response stream ended unexpectedly');
    expect(result.detail).toContain('did not report a specific cause');
  });

  it('preserves specific provider errors', () => {
    expect(describeInterruption('Rate limit exceeded', true).reason).toBe('Rate limit exceeded');
  });

  it('only promises continuation when progress can be resumed', () => {
    const result = describeInterruption('HTTP 500', false);
    expect(result.detail).toContain('No resumable progress was saved');
    expect(result.detail).not.toContain('Retry picks up');
  });


});

describe('persisted interruption after completion', () => {
  const stale = [{ id: 'tool-call', role: 'assistant' as const, content: '', toolCalls: [{ id: 'call', name: 'bash', input: {} }], createdAt: 1 }];
  it('ignores stale tool calls while the finished reply awaits its transcript', () => {
    expect(shouldShowPersistedInterruption(stale, true, false)).toBe(false);
    expect(shouldShowPersistedInterruption(stale, false, true)).toBe(false);
    const finished = [...stale, { id: 'result', role: 'tool' as const, content: 'ok', toolResult: { toolCallId: 'call', output: 'ok' }, createdAt: 2 }, { id: 'final', role: 'assistant' as const, content: 'Done.', createdAt: 2 }];
    expect(shouldShowPersistedInterruption(finished, false, false)).toBe(false);
  });
  it('trusts explicit completion over missing historical tool bookkeeping', () => {
    const stats = { providerId: 'p', modelId: 'm', inputTokens: 1, outputTokens: 1, wallMs: 1, calls: 1, stop: 'complete' as const };
    const final = { id: 'final', role: 'assistant' as const, content: 'Finished.', createdAt: 2, turnStats: stats };
    expect(shouldShowPersistedInterruption([...stale, final], false, false)).toBe(false);
    expect(shouldShowPersistedInterruption([...stale, { ...final, interrupted: true }], false, false)).toBe(true);
    expect(shouldShowPersistedInterruption([...stale, { ...final, turnStats: { ...stats, stop: 'loop' } }], false, false)).toBe(true);
  });
  it('retires a stale inferred warning when the completed transcript arrives', () => {
    expect(reconcileInterruptionNotice(PERSISTED_INTERRUPTION, false)).toBe(null);
    expect(reconcileInterruptionNotice(PERSISTED_INTERRUPTION, true)).toBe(PERSISTED_INTERRUPTION);
    expect(reconcileInterruptionNotice('Stopped', false)).toBe('Stopped');
    expect(reconcileInterruptionNotice('Provider disconnected', false)).toBe('Provider disconnected');
  });
  it('still detects a genuinely interrupted persisted reply', () => {
    expect(shouldShowPersistedInterruption(stale, false, false)).toBe(true);
    expect(shouldShowPersistedInterruption([{ id: 'cut', role: 'assistant', content: 'Partial', interrupted: true, createdAt: 1 }], false, false)).toBe(true);
  });
  it('treats a transcript ending on a tool result as cut off, unless the turn completed', () => {
    const stats = { providerId: 'p', modelId: 'm', inputTokens: 1, outputTokens: 1, wallMs: 1, calls: 1, stop: 'complete' as const };
    const result = { id: 'result', role: 'tool' as const, content: '', toolResult: { toolCallId: 'call', output: 'ok' }, createdAt: 2 };
    expect(shouldShowPersistedInterruption([...stale, result], false, false)).toBe(true);
    expect(shouldShowPersistedInterruption([...stale, result], true, false)).toBe(false);
    expect(shouldShowPersistedInterruption([{ ...stale[0], turnStats: stats }, result], false, false)).toBe(false);
  });
});

describe('question waits', () => {
  it('does not mistake a pending ask_user for interruption', () => {
    const history = [{ id: 'ask', role: 'assistant' as const, content: '', toolCalls: [{ id: 'q', name: 'ask_user', input: {} }], createdAt: 1 }];
    expect(shouldShowPersistedInterruption(history, false, false, true)).toBe(false);
    expect(shouldShowPersistedInterruption(history, false, false, false)).toBe(true);
  });
});

describe('savedTurnFailure', () => {
  const tool = { id: 't', role: 'tool', content: '', createdAt: 1 } as const;
  const failure = { message: 'You hit your usage limit.', afterMessageId: 't' };

  it('brings back a failure that left no mark on the transcript', () => {
    expect(savedTurnFailure({ messages: [tool], turnFailure: failure })).toBe(failure.message);
  });

  it('retires once the transcript has moved on or the failure was dismissed', () => {
    const later = { id: 'u', role: 'user', content: 'again', createdAt: 2 } as const;
    expect(savedTurnFailure({ messages: [tool, later], turnFailure: failure })).toBeNull();
    expect(savedTurnFailure({ messages: [], turnFailure: failure })).toBeNull();
    expect(savedTurnFailure({ messages: [tool], turnFailure: null })).toBeNull();
    expect(savedTurnFailure({ messages: [tool] })).toBeNull();
  });
});

describe('formatResetTime', () => {
  const now = new Date(2026, 10, 15, 10, 0).getTime();

  it('shows the time alone today, the weekday this week and the date after', () => {
    expect(formatResetTime(new Date(2026, 10, 15, 15, 0).getTime(), now, 'en-US')).toBe('3:00 PM');
    expect(formatResetTime(new Date(2026, 10, 16, 9, 30).getTime(), now, 'en-US')).toBe('Mon 9:30 AM');
    expect(formatResetTime(new Date(2026, 10, 25, 10, 0).getTime(), now, 'en-US')).toBe('Nov 25 10:00 AM');
  });
});


test('ChatGPT reconnect is scoped to an enabled ChatGPT account and a confirmed rejection', () => {
  const chatgpt = { kind: 'chatgpt', enabled: true } as const;
  expect(isChatGptSignInRequired(chatgpt, CHATGPT_SIGN_IN_REQUIRED)).toBe(true);
  expect(isChatGptSignInRequired({ ...chatgpt, enabled: false }, CHATGPT_SIGN_IN_REQUIRED)).toBe(false);
  expect(isChatGptSignInRequired({ ...chatgpt, kind: 'openai' }, CHATGPT_SIGN_IN_REQUIRED)).toBe(false);
  expect(isChatGptSignInRequired(chatgpt, undefined)).toBe(false);
  expect(describeInterruption(CHATGPT_SIGN_IN_REQUIRED, false, 'ChatGPT', 'chatgpt').signInExpired).toBe(true);
  for (const message of ['chatgpt 403: unauthorized for this workspace', 'chatgpt 503: session expired at gateway', 'chatgpt 429: token_expired']) {
    expect(isChatGptSignInRequired(chatgpt, message)).toBe(false);
    expect(describeInterruption(message, false, 'ChatGPT', 'chatgpt').signInExpired).toBe(false);
  }
});
