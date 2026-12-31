import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WebTaskState } from '@nekko-agent/shared';
import { WebTaskStripView, webTaskStripWords } from './WebTaskStrip.js';

const state = (patch: Partial<WebTaskState> = {}): WebTaskState => ({ active: true, host: 'fly.io', paused: false, takenOver: false, signingIn: false, ...patch });
const render = (s: WebTaskState, error?: string) => renderToStaticMarkup(<WebTaskStripView state={s} onControl={vi.fn()} error={error} />);
const ops = (s: WebTaskState) => webTaskStripWords(s)?.actions.map((a) => a.op);

it('shows nothing when the chat has no web task open', () => {
  expect(render(state({ active: false }))).toBe('');
  expect(webTaskStripWords(state({ active: false, paused: true }))).toBeNull();
});

it('offers pause and take over while the task runs, and names the site', () => {
  const html = render(state());
  expect(html).toContain('data-web-task-strip="running"');
  expect(html).toContain('fly.io');
  expect(ops(state())).toEqual(['pause', 'takeOver']);
  expect(html).toContain('data-web-task-control="pause"');
});

it('offers resume when paused, and says nothing happens meanwhile', () => {
  const html = render(state({ paused: true }));
  expect(html).toContain('data-web-task-strip="paused"');
  expect(html).toContain('Nothing happens in the browser until you resume.');
  expect(ops(state({ paused: true }))).toEqual(['resume', 'takeOver']);
});

it('offers only hand back while the person has the window, paused or not', () => {
  expect(ops(state({ takenOver: true }))).toEqual(['handBack']);
  expect(ops(state({ takenOver: true, paused: true }))).toEqual(['handBack']);
  expect(render(state({ takenOver: true }))).toContain('Nekko cannot see it');
});

it('offers nothing while a sign-in window is open: closing that window ends it', () => {
  expect(ops(state({ signingIn: true }))).toEqual([]);
  expect(render(state({ signingIn: true }))).toContain('data-web-task-strip="signing-in"');
});

it('shows why a control did not work', () => {
  expect(render(state(), 'This chat has no web task open.')).toContain('role="alert"');
});
