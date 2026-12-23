import { useEffect, useRef, useState } from 'react';
import { placeOf, type SurfaceEntry } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { usePlacements } from '../placements.js';
import { ModFrame } from './ModFrame.js';

/*
 * A plugin's item in the status bar (#4976). The plugin's page runs in its
 * sandboxed frame, which is never shown: all it can do for the bar is give
 * Nekko a short line of text. Nekko draws the button, names the plugin in its
 * tooltip, and tells the page when it is clicked. The page runs only while the
 * bar shows.
 *
 * No frame setting keeps a page from calling `window.focus()`, even in a frame
 * that is not displayed, and then what the person types would go to it. A page
 * nobody sees has no reason to: the first time one takes the focus, Nekko
 * stops it, puts the focus back and says so. It stays stopped until the plugin
 * changes or Nekko restarts.
 */

/** Items stopped for taking the focus, with the plugin content they ran. */
const stopped = new Map<string, string>();

/** For tests: let stopped items run again. */
export function resetStoppedItems() {
  stopped.clear();
}

/** Calls `onTake` with what had the focus when the frame inside `box` takes it. */
function useFocusTaken(box: React.RefObject<HTMLElement | null>, on: boolean, onTake: (before: HTMLElement | null) => void) {
  const take = useRef(onTake);
  take.current = onTake;
  useEffect(() => {
    if (!on) return;
    let before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const check = () => {
      const now = document.activeElement;
      if (now && box.current?.contains(now)) take.current(before);
      else if (now instanceof HTMLElement) before = now;
    };
    // The window blurs when a frame takes the focus from the page. When it goes from one frame to another
    // no event says so here, so look now and then as well.
    window.addEventListener('blur', check);
    document.addEventListener('focusin', check);
    const timer = setInterval(check, 500);
    return () => { window.removeEventListener('blur', check); document.removeEventListener('focusin', check); clearInterval(timer); };
  }, [box, on]);
}

/** The plugins' status bar items that sit in `slot` now. */
export function usePluginStatusItems(slot: string): SurfaceEntry[] {
  const surfaces = useStore((s) => s.pluginSurfaces) ?? [];
  const placements = usePlacements();
  return surfaces.filter((s) => s.kind === 'statusitem' && !!s.from && !!s.entry && placeOf(s, placements) === slot);
}

export function PluginStatusItem({ surface }: { surface: SurfaceEntry }) {
  const [text, setText] = useState('');
  const [clicks, setClicks] = useState(0);
  const content = useStore((s) => s.pluginContent?.[surface.from?.plugin ?? ''] ?? '');
  const [, redraw] = useState(0);
  const runs = stopped.get(surface.id) !== content;
  const box = useRef<HTMLDivElement>(null);
  useFocusTaken(box, runs, (before) => {
    stopped.set(surface.id, content);
    setText('');
    redraw((n) => n + 1);
    // After the frame is gone: it can't take the focus back.
    setTimeout(() => before?.focus());
    useStore.getState().pushToast('info', `${surface.label} was stopped: it tried to take the keyboard from what you were doing. It is from the ${surface.from?.name ?? surface.from?.plugin} plugin.`);
  });
  if (!runs) return null;
  const label = `${surface.label}: ${text}. From the ${surface.from?.name ?? surface.from?.plugin} plugin`;
  return (
    <>
      {text && (
        <button type="button" className="statusbar-item statusbar-item--plugin" data-statusbar-item={surface.id} aria-label={label} title={label} onClick={() => setClicks((n) => n + 1)}>
          <span className="truncate">{text}</span>
        </button>
      )}
      {/* display: none, so the page can't be seen or clicked. */}
      <div ref={box} hidden aria-hidden="true" data-statusbar-frame={surface.id}><ModFrame surface={surface} onStatus={setText} clicks={clicks} /></div>
    </>
  );
}
