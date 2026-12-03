import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { cssRule, stylesheet } from '../tests/css.js';
import { LinesSkeleton, RowsSkeleton, TranscriptSkeleton, ViewSkeleton } from './Skeleton.js';

const count = (html: string, needle: string) => html.split(needle).length - 1;

describe('loading skeletons', () => {
  it('announce themselves once, with every pixel piece hidden from screen readers', () => {
    const html = renderToStaticMarkup(<TranscriptSkeleton />);
    expect(count(html, 'role="status"')).toBe(1);
    expect(html).toContain('aria-label="Loading this chat"');
    expect(html).toContain('aria-busy="true"');
    // Two exchanges: a question and three reply lines each.
    expect(count(html, 'class="pixel-skeleton')).toBe(8);
    expect(count(html, 'aria-hidden="true"')).toBeGreaterThanOrEqual(8);
  });

  it('draws rows and lines in the shape asked for', () => {
    expect(count(renderToStaticMarkup(<RowsSkeleton label="Loading" rows={3} />), 'class="flex items-center gap-2 px-3 h-10"')).toBe(3);
    expect(count(renderToStaticMarkup(<RowsSkeleton label="Loading" rows={2} dense />), 'h-8"')).toBe(2);
    expect(count(renderToStaticMarkup(<LinesSkeleton label="Loading" lines={4} />), 'class="pixel-skeleton')).toBe(4);
  });

  it('shows the Agents wall as its chat list beside a transcript, unless the list was hidden', () => {
    const withPanel = renderToStaticMarkup(<ViewSkeleton view="command" />);
    expect(withPanel).toContain('aria-label="Loading your agents"');
    expect(withPanel).toContain('w-64');
    expect(renderToStaticMarkup(<ViewSkeleton view="command" agentPanel={false} />)).not.toContain('w-64');
    expect(renderToStaticMarkup(<ViewSkeleton view="settings" />)).toContain('aria-label="Loading this page"');
  });

  it('waits a beat before fading in, so a quick load never flashes one', () => {
    const rule = cssRule(stylesheet('styles.css'), '.skeleton-group');
    expect(rule.animation).toMatch(/skeleton-wait .*120ms both/);
  });

  it('fades in even while the app is inactive, so a skeleton is never stuck invisible', () => {
    expect(cssRule(stylesheet('styles.css'), 'html[data-app-inactive] .skeleton-group')['animation-play-state']).toBe('running !important');
  });
});
