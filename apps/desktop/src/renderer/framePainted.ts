/**
 * The launch cover (main.tsx) lifts once the app frame is on screen: the title
 * bar, the rail, and the view or its skeleton. Waiting for settings, providers
 * and every open transcript held a blank cover over the window on a slow
 * engine; the skeletons now show what is still on its way.
 */
let markPainted: () => void = () => {};

/** Settles once the app frame has painted. */
export const framePainted = new Promise<void>((resolve) => { markPainted = resolve; });

/** Called once the frame has committed: it is on screen from the next frame. */
export function frameCommitted(): void {
  requestAnimationFrame(() => markPainted());
}
