import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { timeFirstWindow } from './launchTiming.js';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

function launch() {
  vi.useFakeTimers();
  vi.setSystemTime(1300);
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  const probe = vi.fn(async () => true);
  const webContents = Object.assign(new EventEmitter(), { executeJavaScript: probe });
  const win = Object.assign(new EventEmitter(), { webContents, isVisible: () => true, isDestroyed: () => false });
  timeFirstWindow(win as unknown as BrowserWindow, 1000, 1100);
  webContents.emit('did-finish-load');
  return { win, probe, log };
}

it('measures once from process creation, not just renderer load', async () => {
  const { win, probe, log } = launch();
  await vi.advanceTimersByTimeAsync(100);
  expect(probe).not.toHaveBeenCalled();
  win.emit('show');
  await vi.advanceTimersByTimeAsync(60);
  expect(log).toHaveBeenCalledExactlyOnceWith('Nekko launch', {
    readyMs: 100, windowMs: 300, loadedMs: 300, shownMs: 400, composerMs: 420,
  });
});

it('reports a missing editor instead of counting the window as usable', async () => {
  const { win, probe, log } = launch();
  probe.mockResolvedValue(false);
  win.emit('show');
  await vi.advanceTimersByTimeAsync(16000);
  expect(log).toHaveBeenCalledExactlyOnceWith('Nekko launch', expect.objectContaining({ composerMs: null }));
  expect(vi.getTimerCount()).toBe(0);
});
