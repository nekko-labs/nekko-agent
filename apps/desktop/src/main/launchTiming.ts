import type { BrowserWindow } from 'electron';

// Opt-in diagnostic. Never read the editor value or return page contents.
export function timeFirstWindow(win: BrowserWindow, created: number, ready: number) {
  const windowMs = Date.now() - created;
  let shownMs: number | null = null;
  win.once('show', () => { shownMs = Date.now() - created; });
  win.webContents.once('did-finish-load', () => {
    const loadedMs = Date.now() - created;
    const start = Date.now();
    let checking = false;
    let finished = false;
    const timer = setInterval(async () => {
      if (win.isDestroyed() || Date.now() - start > 15000) {
        finished = true;
        clearInterval(timer);
        console.info('Nekko launch', { readyMs: ready - created, windowMs, shownMs, loadedMs, composerMs: null });
        return;
      }
      if (checking || shownMs === null || !win.isVisible()) return;
      checking = true;
      const available = await win.webContents.executeJavaScript(
        `[...document.querySelectorAll('main .composer [contenteditable="true"], main .composer textarea:not(:disabled):not(:read-only)')]
          .some(el => el.checkVisibility({ visibilityProperty: true }) && el.getClientRects().length && !el.closest('[inert], [aria-disabled="true"]') && !document.querySelector('[aria-modal="true"]'))`,
      ).catch(() => false);
      checking = false;
      if (finished || !available || win.isDestroyed() || !win.isVisible()) return;
      clearInterval(timer);
      console.info('Nekko launch', { readyMs: ready - created, windowMs, shownMs, loadedMs, composerMs: Date.now() - created });
    }, 20);
  });
}
