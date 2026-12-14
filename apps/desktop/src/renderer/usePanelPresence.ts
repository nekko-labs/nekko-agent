import { useLayoutEffect, useState } from 'react';
import { reducedMotionQuery } from './motion.js';

/** Retain outgoing content only for its CSS transition; reopening cancels removal. */
export function usePanelPresence(show: boolean) {
  const [retained, setRetained] = useState(show);
  useLayoutEffect(() => {
    if (show) { setRetained(true); return; }
    const motion = reducedMotionQuery();
    if (motion.matches) { setRetained(false); return; }
    const finish = () => setRetained(false);
    // Two frames past the 220ms transition: its clock starts with the frame
    // after the change, and leaving before it reached no size moved the wall
    // a few pixels back in its last frame (#4004).
    const timer = setTimeout(finish, 220 + 34);
    const changed = () => { if (motion.matches) finish(); };
    motion.addEventListener?.('change', changed);
    return () => { clearTimeout(timer); motion.removeEventListener?.('change', changed); };
  }, [show]);
  return show || retained;
}
