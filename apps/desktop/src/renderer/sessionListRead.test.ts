// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useStore } from './store.js';
import { TYPING_WAIT_MAX_MS, refreshSessionsSoon } from './sessionListRead.js';

const refreshSessions = vi.fn(async () => {});
const type = () => {
  document.body.innerHTML = '<textarea></textarea>';
  document.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
};
beforeEach(() => { vi.useFakeTimers(); vi.advanceTimersByTime(5000); refreshSessions.mockClear(); useStore.setState({ refreshSessions }); });
afterEach(() => { vi.useRealTimers(); });

it('shares one read between everything that asks before it starts, and reads again for a later ask', async () => {
  await Promise.all([refreshSessionsSoon(), refreshSessionsSoon(), refreshSessionsSoon()]);
  expect(refreshSessions).toHaveBeenCalledOnce();
  await refreshSessionsSoon();
  expect(refreshSessions).toHaveBeenCalledTimes(2);
});

it('waits for a pause in typing, but not forever', async () => {
  type();
  const paused = refreshSessionsSoon();
  await vi.advanceTimersByTimeAsync(500);
  expect(refreshSessions).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(750);
  await paused;
  expect(refreshSessions).toHaveBeenCalledOnce();

  type();
  const busy = refreshSessionsSoon();
  for (let at = 0; at < TYPING_WAIT_MAX_MS + 250; at += 250) { type(); await vi.advanceTimersByTimeAsync(250); }
  await busy;
  expect(refreshSessions).toHaveBeenCalledTimes(2);
});
