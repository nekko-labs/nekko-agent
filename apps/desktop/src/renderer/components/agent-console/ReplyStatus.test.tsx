import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { cssRule, stylesheet } from '../../tests/css.js';
import { describe, expect, it } from 'vitest';
import { emptyLiveActivity } from '@nekko-agent/shared';
import { fmtTurnElapsed, replyIconState, ReplyStatus } from './ReplyStatus.js';

describe('reply measurements', () => {
  it('shows only elapsed time while a run has no token counts', () => {
    const html = renderToStaticMarkup(<ReplyStatus streaming status="Thinking" elapsed={45} tps={0} out={0} last={null} />);
    expect(html).not.toContain('tok/s');
    expect(html).not.toContain('total tokens');
    expect(html).toContain('>45s<');
  });
  it('pins the live numbers to the right, after a larger label that ends in the dots', () => {
    const html = renderToStaticMarkup(<ReplyStatus streaming status="Running 1 tool" elapsed={25} tps={0} out={464} last={null} iconState="terminal" />);
    // The label reads at text-sm; the numbers keep the row's text-xs.
    expect(html).toMatch(/<div class="flex items-center gap-3 pt-2 [^"]*"[^>]*data-reply-live="true"><span class="relative flex min-w-0 items-center text-sm text-ink-soft">/);
    expect(html.indexOf('>Running 1 tool<')).toBeLessThan(html.indexOf('class="dots"'));
    expect(html).not.toContain('dots-lead');
    expect(html).toMatch(/<span class="ml-auto[^"]*" data-reply-stats="true"><span>464 total tokens<\/span><span title="[^"]*">· 25s<\/span><\/span>/);
    // The icon takes the theme's primary colour.
    // It hangs in the transcript's gutter, in line with the step icons (.reply-live-icon).
    expect(html).toMatch(/class="reply-live-icon flex shrink-0 text-accent" data-reply-tint="true"><span[^>]*data-reply-icon="terminal"/);
  });
  it('adds each number once it has a value', () => {
    const live = { streaming: true, status: 'Working', elapsed: 5, last: null };
    const counted = renderToStaticMarkup(<ReplyStatus {...live} tps={0} out={120} />);
    expect(counted).not.toContain('tok/s');
    expect(counted).toContain('>120 total tokens<');
    expect(counted).toContain('>· 5s<');
    const rated = renderToStaticMarkup(<ReplyStatus {...live} tps={24} out={0} estimatedRate />);
    expect(rated).toContain('>~24 tok/s<');
    expect(rated).not.toContain('total tokens');
  });
  it('keeps measurements alongside the completion label', () => {
    const html = renderToStaticMarkup(<ReplyStatus streaming={false} status="" elapsed={0} tps={0} out={0} last={{ out: 120, tps: 24, secs: 9 }} done="Finished work" />);
    expect(html).toContain('Done.');
    expect(html).toContain('120 total tokens');
    expect(html).toContain('24');
    expect(html).toContain('9s');
  });
  it('shows a watch-backed idle deadline, rounding minutes and using hours above an hour', () => {
    const base = { streaming: false, status: '', elapsed: 0, tps: 0, out: 0, last: null, done: 'Finished work', now: 100000 };
    expect(renderToStaticMarkup(<ReplyStatus {...base} nextWakeAt={base.now + 60_000} />)).toContain('Sleeping · will check in 1 min');
    expect(renderToStaticMarkup(<ReplyStatus {...base} nextWakeAt={base.now + 61 * 60_000} />)).toContain('Sleeping · will check in 2 hours');
    expect(renderToStaticMarkup(<ReplyStatus {...base} nextWakeAt={base.now + 3 * 3600_000} />)).toContain('Sleeping · will check in 3 hours');
    expect(renderToStaticMarkup(<ReplyStatus {...base} nextWakeAt={base.now - 1000} />)).toContain('Sleeping · will check in 1 min');
    expect(renderToStaticMarkup(<ReplyStatus {...base} nextWakeAt={null} />)).toContain('Done.');
  });
  it('puts the measurements on the line after the sleeping label', () => {
    const html = renderToStaticMarkup(<ReplyStatus streaming={false} status="" elapsed={0} tps={0} out={1300} last={{ out: 1300, tps: 0, secs: 61 }} nextWakeAt={100000 + 13 * 60_000} now={100000} />);
    expect(html).toMatch(/<span class="basis-full" data-reply-sleeping="true">Sleeping · will check in 13 mins<\/span><span[^>]*>1.3k total tokens<\/span>/);
    expect(html).toContain('· 1m 1s');
    const done = renderToStaticMarkup(<ReplyStatus streaming={false} status="" elapsed={0} tps={0} out={0} last={{ out: 1, tps: 0, secs: 1 }} done="Done" />);
    expect(done).toContain('>· 1 total tokens');
    expect(done).not.toContain('basis-full');
  });
  it('keeps active and blocked states ahead of sleeping', () => {
    const base = { status: 'Working', elapsed: 0, tps: 0, out: 0, last: null, nextWakeAt: 200000, now: 100000 };
    const active = renderToStaticMarkup(<ReplyStatus {...base} streaming />);
    expect(active).toContain('<span class="live-activity-label truncate">Working</span>');
    expect(active).not.toContain('Sleeping');
    const blocked = renderToStaticMarkup(<ReplyStatus {...base} streaming={false} blocked="Waiting for approval" done="Finished" />);
    expect(blocked).toContain('Waiting for approval');
    expect(blocked).not.toContain('Sleeping');
    expect(blocked).not.toContain('live-activity-label');
  });
  it('says a running reply is waiting for approval instead of naming the paused step (#3288)', () => {
    const html = renderToStaticMarkup(<ReplyStatus streaming status="Running cd" elapsed={11844} tps={48} out={3800} last={null} blocked="Waiting for approval" />);
    expect(html).toContain('Waiting for approval');
    expect(html).not.toContain('Running cd');
    expect(html).toContain('data-reply-blocked');
  });
  it('shows nothing for an idle, unmeasured chat instead of a "Reply stats" placeholder', () => {
    const html = renderToStaticMarkup(<ReplyStatus streaming={false} status="" elapsed={0} tps={0} out={0} last={null} />);
    expect(html).toBe('');
    expect(html).not.toContain('Reply stats');
  });
  it('leaves finished numbers to the reply in the transcript once they are persisted', () => {
    const last = { out: 120, tps: 24, secs: 9 };
    expect(renderToStaticMarkup(<ReplyStatus streaming={false} status="" elapsed={0} tps={0} out={0} last={last} done="Finished" persisted />)).toBe('');
    // Sleeping still says so, without repeating the numbers.
    const sleeping = renderToStaticMarkup(<ReplyStatus streaming={false} status="" elapsed={0} tps={0} out={0} last={last} persisted nextWakeAt={200000} now={100000} />);
    expect(sleeping).toContain('Sleeping');
    expect(sleeping).not.toContain('total tokens');
  });
});

it('labels provisional streaming rates as estimates', () => {
  const html = renderToStaticMarkup(<ReplyStatus streaming status="Working" elapsed={2} tps={24} out={0} last={null} estimatedRate />);
  expect(html).toContain('~24');
  expect(html).toContain('Estimated tokens per second');
});

describe('reply status icon', () => {
  it.each(['bash', 'functions.bash', 'start_process', 'read_process', 'kill_process'])('shows terminal work only while %s runs', (label) => {
    const activity = emptyLiveActivity(0);
    activity.steps.push({ id: 'tool', kind: 'tool', label, detail: '', at: 0, status: 'running' });
    expect(replyIconState(activity)).toBe('terminal');
    activity.steps[0].status = 'ok';
    expect(replyIconState(activity)).toBe('thinking');
  });

  it('keeps Nekko for other tools, writing, and startup', () => {
    expect(replyIconState(undefined)).toBe('idle');
    const activity = emptyLiveActivity(0);
    expect(replyIconState(activity)).toBe('idle');
    activity.tail = 'Writing a reply';
    expect(replyIconState(activity)).toBe('idle');
    activity.thinking = 'Considering the next step';
    expect(replyIconState(activity)).toBe('thinking');
    activity.steps.push({ id: 'read', kind: 'tool', label: 'read_file', detail: '', at: 0, status: 'running' });
    expect(replyIconState(activity)).toBe('idle');
  });

  it.each(['thinking', 'terminal'] as const)('renders the %s animation in the live row', (state) => {
    const html = renderToStaticMarkup(<ReplyStatus streaming status="Working" elapsed={334} tps={0} out={3300} last={null} iconState={state} />);
    expect(html).toContain(`data-reply-icon="${state}"`);
    expect(html).toContain(state === 'thinking' ? 'reply-thought-bubble' : 'reply-terminal-lines');
    expect(html).not.toContain('pixel-head');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('5m 34s');
  });

  it('shows the turn clock in minutes and how long a wait has been quiet', () => {
    expect(fmtTurnElapsed(48)).toBe('48s');
    expect(fmtTurnElapsed(572.6)).toBe('9m 33s');
    expect(fmtTurnElapsed(3840)).toBe('1h 4m');
    const html = renderToStaticMarkup(<ReplyStatus streaming status="Waiting on 1 background task" elapsed={573} tps={0} out={0} last={null} quiet="Last activity 4m 5s ago" />);
    expect(html).toContain('9m 33s');
    expect(html).toContain('· Last activity 4m 5s ago');
    expect(html).not.toContain('Tool times measure');
  });

  it('defaults to the working Nekko', () => {
    const html = renderToStaticMarkup(<ReplyStatus streaming status="Working" elapsed={1} tps={0} out={0} last={null} />);
    expect(html).toContain('pixel-working');
    expect(html).not.toContain('data-reply-icon');
  });

  it('stills the icons under reduced motion', () => {
    const css = stylesheet('styles.css');
    for (const selector of ['.reply-activity-icon', '.reply-activity-icon *']) {
      expect(cssRule(css, selector, { media: 'prefers-reduced-motion: reduce' }).animation, selector).toBe('none !important');
    }
  });
});
