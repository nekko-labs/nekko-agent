import { flushSync } from 'react-dom';
import type { AppSettings } from '@nekko-agent/shared';
import { reducedMotion } from '../../motion.js';
import { useStore } from '../../store.js';

/*
 * Changing the theme recolours everything at once, so the page is shown as two
 * pictures: a new theme fades over the old one, and light or dark opens as a
 * circle from the switch you pressed (docs/design-system.md, motion table).
 */

const REVEAL_MS = 380;

/** Save a theme change and show it. `from`: the switch light or dark opens from; without it the new theme fades in. */
export async function changeLook(patch: Partial<AppSettings>, from?: Element | null): Promise<void> {
  let next: AppSettings;
  try { next = await window.nekko.updateSettings(patch); } catch (e) { useStore.getState().pushToast('error', (e as Error).message); return; }
  const apply = () => flushSync(() => {
    useStore.setState({ settings: next, settingsError: null });
    useStore.getState().applyTheme();
  });
  if (typeof document.startViewTransition !== 'function' || reducedMotion()) { apply(); return; }
  const root = document.documentElement;
  const box = from?.getBoundingClientRect();
  root.dataset.lookChange = box ? 'reveal' : 'fade';
  try {
    const change = document.startViewTransition(apply);
    void change.ready.then(() => {
      if (!box) return;
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      const far = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
      root.animate({ clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${far}px at ${x}px ${y}px)`] }, { duration: REVEAL_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', pseudoElement: '::view-transition-new(root)' });
    }, () => {});
    await change.finished.catch(() => {});
  } finally {
    delete root.dataset.lookChange;
  }
}
