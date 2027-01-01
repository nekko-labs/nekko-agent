import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { FEEDBACK_CONTRIBUTING_URL, FEEDBACK_ISSUES_URL } from '@nekko-agent/shared';
import { FeedbackBody, FeedbackSheet, OtherWays, feedbackLinkSource, feedbackOpening } from './FeedbackSheet.js';

// The real Modal portals into document.body, which server rendering has none of.
vi.mock('./primitives/index.js', async (original) => ({
  ...await original<typeof import('./primitives/index.js')>(),
  Modal: ({ children }: { children: React.ReactNode }) => <div role="dialog">{children}</div>,
}));

describe('Send feedback sheet', () => {
  const html = () => renderToStaticMarkup(<FeedbackBody onClose={() => {}} />);

  it('stays closed until something opens it', () => {
    expect(renderToStaticMarkup(<FeedbackSheet />)).toBe('');
  });

  it('opens on the choice, with nothing chosen for the person', () => {
    expect(html()).toContain('Needs improvement');
    expect(html()).toContain('data-testid="feedback-kind-good"');
    expect(html()).not.toMatch(/<input[^>]*checked/);
  });

  it('keeps the contributing line in view from the start, and the other ways back until a choice', () => {
    expect(html()).toContain(`href="${FEEDBACK_CONTRIBUTING_URL}"`);
    expect(html()).not.toContain('Other ways');
    expect(html()).not.toContain('data-testid="feedback-email"');
    expect(renderToStaticMarkup(<OtherWays kind={null} info={null} />)).toBe('');
  });

  it('offers the agent, GitHub and email routes under Other ways on Needs improvement', () => {
    const improve = renderToStaticMarkup(<OtherWays kind="improve" info={null} />);
    expect(improve).toContain('Let an agent help you write it');
    expect(improve).toContain('File the issue only after I approve');
    expect(improve).toContain('Create a GitHub issue yourself');
    expect(improve).toContain(`href="${FEEDBACK_ISSUES_URL}"`);
    expect(improve).toMatch(/<details[\s\S]*Email us at[\s\S]*feedback@nekkoagent\.com[\s\S]*<\/details>/);
  });

  it('offers GitHub star support and email on Good, without the improvement routes', () => {
    const good = renderToStaticMarkup(<OtherWays kind="good" info={null} />);
    expect(good).toContain('Give us a GitHub star!');
    expect(good).toContain('data-testid="github-star-support"');
    expect(good).toContain('Email us at');
    expect(good).toContain('feedback@nekkoagent.com');
    expect(good).toContain('data-testid="feedback-email-copy"');
    expect(good).not.toContain('Other ways');
    expect(good).not.toContain('<details');
  });

  it('holds back the fields and Send until a choice is made', () => {
    expect(html()).not.toContain('data-testid="feedback-fields"');
    expect(html()).not.toContain('data-testid="feedback-send"');
    expect(html()).not.toContain('Include app info');
  });

  it('opens from the crash offer with the crash filled in and the app info on', () => {
    const crash = renderToStaticMarkup(<FeedbackBody onClose={() => {}} draft={{ kind: 'improve', summary: "Nekko's engine stopped unexpectedly (0xC0000409)", includeInfo: true }} />);
    expect(crash).toContain('data-testid="feedback-fields"');
    expect(crash).toContain('value="Nekko&#x27;s engine stopped unexpectedly (0xC0000409)"');
    expect(crash).toMatch(/aria-checked="true"[^>]*aria-label="Include app info"|aria-label="Include app info"[^>]*aria-checked="true"/);
  });

  it('fills in a written-up crash description and points at Send', () => {
    const crash = renderToStaticMarkup(<FeedbackBody onClose={() => {}} draft={{ kind: 'improve', summary: 'Engine stopped', description: 'What went wrong\nIt stopped.', includeInfo: true }} />);
    expect(crash).toContain('What went wrong\nIt stopped.');
    expect(crash).toContain('data-testid="feedback-ready"');
    expect(crash).toContain('Good to go!');
    expect(crash).toContain('Click here to send');
    expect(crash).toContain('or make any edits first.');
  });

  it('shows no ready hint for a note the person has yet to write', () => {
    expect(renderToStaticMarkup(<FeedbackBody onClose={() => {}} draft={{ kind: 'improve', summary: 'x' }} />)).not.toContain('feedback-ready');
    expect(html()).not.toContain('feedback-ready');
  });

  it('reads the way in and any draft from the open event', () => {
    expect(feedbackOpening('rail')).toEqual({ source: 'rail' });
    expect(feedbackOpening('made-up')).toEqual({ source: 'link' });
    const draft = { kind: 'improve' as const, summary: 'x', includeInfo: true };
    expect(feedbackOpening({ source: 'crash', draft })).toEqual({ source: 'crash', draft });
  });

  it('names the way in from the link the menu, the tray or another app sent', () => {
    expect(feedbackLinkSource('nekko-agent://feedback')).toBe('link');
    expect(feedbackLinkSource('nekko-agent://feedback?from=menu')).toBe('menu');
    expect(feedbackLinkSource('nekko-agent://feedback?from=tray')).toBe('tray');
    expect(feedbackLinkSource('nekko-agent://feedback?from=elsewhere')).toBe('link');
    expect(feedbackLinkSource('nekko-agent://feedbackx')).toBeNull();
    expect(feedbackLinkSource('nekko-agent://settings')).toBeNull();
  });
});

