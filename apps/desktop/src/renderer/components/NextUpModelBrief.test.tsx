// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { PendingInput, SessionSummary } from '@nekko-agent/shared';
import { DEFAULT_NEXT_UP, briefFacts, needsYou, readNextUp } from '../nextUp.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Object.assign(SVGSVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });

const nekko = { writeBrief: vi.fn(async () => 'Billing migration needs your call on the old prices.'), fetchConnector: vi.fn(async () => []) };
(window as unknown as { nekko: object }).nekko = nekko;
const { NextUpPanel } = await import('./NextUpPanel.js');

const now = Date.now();
const chat = { id: 'a', title: 'Billing migration', createdAt: 0, updatedAt: now, messageCount: 1, exchangeCount: 1, transcriptTokens: 0, stalled: false, prUrls: [], imageCount: 0 } as unknown as SessionSummary;
const pending: Record<string, PendingInput> = { a: { sessionId: 'a', question: { callId: 'c', askedAt: now - 60_000, questions: [{ id: 'q', header: 'Prices', question: 'Keep the old price IDs?', options: [] }] } } };

describe('briefFacts', () => {
  it('lists what waits, with no times and no to-dos', () => {
    const facts = briefFacts({ needs: needsYou(pending, [chat], now), unfinished: [{ sessionId: 'b', title: 'Docs', why: 'stopped on an error', at: now }], assigned: [{ source: 'linear', task: { id: 'L1', title: 'Fleet empty state' } as never }] });
    expect(facts).toBe([
      'Agents waiting on you, longest first (1):', '- "Billing migration" needs an answer: Keep the old price IDs?',
      'Chats that stopped before finishing (1):', '- "Docs": stopped on an error',
      'Tickets assigned to you (1):', '- Fleet empty state (Linear)',
    ].join('\n'));
    expect(briefFacts({ needs: [], unfinished: [], assigned: [] })).toBe('');
  });

  it('keeps the setting only when it is on', () => {
    expect(readNextUp({ modelBrief: true }).modelBrief).toBe(true);
    expect(readNextUp({ modelBrief: 'yes' })).not.toHaveProperty('modelBrief');
  });
});

let root: Root | undefined;
let host: HTMLDivElement;
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root?.unmount()); host.remove(); vi.useRealTimers(); });

async function render(modelBrief: boolean) {
  await act(async () => {
    root!.render(<NextUpPanel prefs={{ ...DEFAULT_NEXT_UP, show: true, modelBrief }} setPrefs={vi.fn()} pending={pending} sessions={[chat]} running={new Set()} onOpenChat={vi.fn()} onHandToAgent={vi.fn()} />);
  });
}

describe('A model-written brief', () => {
  it('shows the composed brief, then the model\u2019s once it is written', async () => {
    await render(true);
    expect(host.textContent).toContain('has been waiting');
    await act(async () => { vi.advanceTimersByTime(900); });
    await act(async () => {});
    expect(nekko.writeBrief).toHaveBeenCalledWith(expect.stringContaining('"Billing migration" needs an answer'));
    expect(host.textContent).toContain('Billing migration needs your call on the old prices.');
    expect(host.querySelector('[data-model-brief]')).not.toBeNull();
    expect(host.textContent).toContain('Answer in chat');
  });

  it('asks no model while it is off', async () => {
    await render(false);
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(nekko.writeBrief).not.toHaveBeenCalled();
    expect(host.querySelector('[data-model-brief]')).toBeNull();
  });
});
