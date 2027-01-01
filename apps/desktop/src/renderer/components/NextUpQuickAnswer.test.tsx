// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { PendingInput, SessionSummary } from '@nekko-agent/shared';
import { DEFAULT_NEXT_UP, quickAnswer, type NextUpTab } from '../nextUp.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no SMIL; the status icons pause theirs.
Object.assign(SVGSVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });

const nekko = {
  answerQuestion: vi.fn(async () => {}),
  approveTool: vi.fn(async () => {}),
  setSessionOptions: vi.fn(async () => null),
  updateSettings: vi.fn(async () => null),
  fetchConnector: vi.fn(async () => []),
};
(window as unknown as { nekko: object }).nekko = nekko;
const { NextUpPanel } = await import('./NextUpPanel.js');

const now = Date.now();
const chat = (id: string, title: string) => ({ id, title, createdAt: 0, updatedAt: now, messageCount: 1, exchangeCount: 1, transcriptTokens: 0, stalled: false, prUrls: [], imageCount: 0 }) as unknown as SessionSummary;
const question = (extra: Record<string, unknown> = {}, options = [{ label: 'Keep them' }, { label: 'Archive them' }]): PendingInput => ({
  sessionId: 'a', question: { callId: 'c1', askedAt: now - 60_000, questions: [{ id: 'q', header: 'Prices', question: 'Keep the old price IDs?', options, ...extra }] },
});
const approval = (severity: 'low' | 'medium' | 'high'): PendingInput => ({
  sessionId: 'b', approval: { call: { id: 'c2', name: 'run_command', input: {} } as never, reason: 'Wants to run: git push', severity, requestedAt: now - 30_000 },
});

describe('quickAnswer', () => {
  it('answers a plain choice or a low-risk approval, and leaves the rest to the chat', () => {
    expect(quickAnswer(question())).toEqual({ kind: 'choice', callId: 'c1', questionId: 'q', options: [{ label: 'Keep them', description: undefined }, { label: 'Archive them', description: undefined }] });
    expect(quickAnswer(question({ multiSelect: true }))).toBeUndefined();
    expect(quickAnswer(question({}, [{ label: 'Only one' }]))).toBeUndefined();
    expect(quickAnswer(question({}, [{ label: 'Open', action: { kind: 'open' } } as never, { label: 'No' }]))).toBeUndefined();
    expect(quickAnswer(approval('medium'))).toEqual({ kind: 'approval', callId: 'c2', tool: 'run_command' });
    expect(quickAnswer(approval('high'))).toBeUndefined();
    expect(quickAnswer({ sessionId: 'x', secret: { callId: 's', name: 'KEY', reason: 'r', requestedAt: 1 } as never })).toBeUndefined();
  });
});

let root: Root | undefined;
let host: HTMLDivElement;
beforeEach(() => { vi.clearAllMocks(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root?.unmount()); host.remove(); });

async function render(tab: NextUpTab, pending: Record<string, PendingInput>) {
  await act(async () => {
    root!.render(<NextUpPanel prefs={{ ...DEFAULT_NEXT_UP, show: true, tab }} setPrefs={vi.fn()} pending={pending} sessions={[chat('a', 'Billing migration'), chat('b', 'Release')]} running={new Set()} onOpenChat={vi.fn()} onHandToAgent={vi.fn()} onReviewUnfinished={() => {}} />);
  });
}
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)!;

describe('Answering from Next up', () => {
  it('sends a picked option from the list, then says so', async () => {
    await render('next', { a: question() });
    await act(async () => { button('Archive them').click(); });
    expect(nekko.answerQuestion).toHaveBeenCalledWith('a', 'c1', [{ questionId: 'q', labels: ['Archive them'] }]);
    expect(host.textContent).toContain('Answered: Archive them');
    expect(button('Keep them')).toBeUndefined();
  });

  it('approves or denies once from the brief, with the chat a click away', async () => {
    await render('brief', { b: approval('low') });
    expect(button('Open chat')).toBeDefined();
    await act(async () => { button('Approve').click(); });
    expect(nekko.approveTool).toHaveBeenCalledWith('b', 'c2', true);
    expect(nekko.setSessionOptions).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Approved once');
  });

  it('keeps high-risk approvals in the chat', async () => {
    await render('brief', { b: approval('high') });
    expect(button('Approve')).toBeUndefined();
    expect(button('Review in chat')).toBeDefined();
  });
});
