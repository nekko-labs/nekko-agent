import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PendingInput, SessionSummary } from '@nekko-agent/shared';
import { NextUpPanel } from './NextUpPanel.js';
import { PanelToggles } from './PanelToggles.js';
import { DEFAULT_WALL_STATE } from '../commandWall.js';
import { DEFAULT_NEXT_UP, type NextUpPrefs } from '../nextUp.js';

const chat = { id: 'a', title: 'Billing migration', createdAt: 0, updatedAt: Date.now(), messageCount: 1, exchangeCount: 1, transcriptTokens: 0, stalled: false, prUrls: [], imageCount: 0 } as unknown as SessionSummary;
const pending: Record<string, PendingInput> = { a: { sessionId: 'a', question: { callId: 'c', askedAt: Date.now() - 42 * 60000, questions: [{ id: 'q', header: 'Prices', question: 'Keep the old price IDs?', options: [] }] } } };

function panel(prefs: Partial<NextUpPrefs>) {
  return renderToStaticMarkup(<NextUpPanel prefs={{ ...DEFAULT_NEXT_UP, ...prefs }} setPrefs={vi.fn()} pending={pending} sessions={[chat]} running={new Set()} onOpenChat={vi.fn()} onHandToAgent={vi.fn()} onReviewUnfinished={() => {}} />);
}

describe('Next up panel', () => {
  it('renders nothing while closed', () => {
    expect(panel({ show: false })).toBe('');
  });

  it('opens on the brief, with the five tabs in its top bar and the waiting count on Next up', () => {
    const html = panel({ show: true });
    expect(html).toContain('data-side="right"');
    for (const tab of ['brief', 'next', 'did', 'todos', 'notes']) expect(html).toContain(`data-next-up-tab="${tab}"`);
    expect(html).toContain('aria-label="Next up, 1"');
    expect(html).toContain('data-next-up-brief');
    expect(html).toContain('1 waiting on you');
    expect(html).toContain('Billing migration</a> has been waiting 42 minutes for an answer');
    expect(html).toContain('Answer in chat');
  });

  it('lists what needs you on the Next up tab, and says what is missing elsewhere', () => {
    const html = panel({ show: true, tab: 'next', side: 'bottom' });
    expect(html).toContain('data-next-up-section="needs"');
    expect(html).toContain('data-next-up-item="a"');
    expect(html).toContain('No task tools in Next up.');
  });
});

describe('Panels toggles', () => {
  it('shows a toggle for each panel, and the waiting count on Next up while it is closed', () => {
    const html = renderToStaticMarkup(<PanelToggles wall={DEFAULT_WALL_STATE} setWall={vi.fn()} waiting={3} />);
    expect(html).toContain('data-panel-toggle="next-up"');
    expect(html).toContain('data-panel-toggle="monitors"');
    expect(html).toContain('aria-label="Next up, 3 waiting on you"');
    expect(html).toContain('wall-panel-toggle__badge');
    const open = renderToStaticMarkup(<PanelToggles wall={{ ...DEFAULT_WALL_STATE, nextUp: { ...DEFAULT_NEXT_UP, show: true } }} setWall={vi.fn()} waiting={3} />);
    expect(open).not.toContain('wall-panel-toggle__badge');
  });
});
