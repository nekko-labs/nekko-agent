import { allPanes, type WbPane } from './layout.js';
import { artifactKind } from './artifactsIndex.js';
import type { CommandWallState } from './commandWall.js';

/**
 * Opening a window beside an agent (a design, a code file, Files, Changes, the
 * in-agent browser) gives that agent the screen for a while (#4004, #4928):
 * the wall shows it as Single agent and the Agents and Monitors panels step
 * aside. Closing the last one puts everything back.
 *
 * Nothing here is ever saved. The wall keeps its own layout, panels and sizes
 * untouched underneath, and the screen shows `immersed(wall, immersion)` on top,
 * so putting things back is just dropping the immersion. A choice made while
 * immersed (switching to Multi-agent, opening a panel) is a deliberate one: it
 * is released from the immersion and kept.
 */
export interface Immersion {
  /** What opened it: `<pane id>` of the companion or wall window. Gone means closed. */
  key: string;
  /** The window shown alone: the chat the companion sits beside, or the file/browser window itself. */
  hero: string;
  /** Still held to Single agent (false once the person picked a layout themselves). */
  mode: boolean;
  /** Agents panel still held closed. */
  agents: boolean;
  /** Monitors panel still held closed. */
  monitors: boolean;
}

/**
 * A window on the wall itself that takes the screen when it opens: the
 * browser, or a file Library would list (not code, not a folder). Every
 * window beside an agent takes it, whatever it shows (#4928).
 */
export function isImmersivePane(pane: Pick<WbPane, 'kind' | 'refId'>): boolean {
  if (pane.kind === 'browser') return true;
  return pane.kind === 'file' && artifactKind(pane.refId) !== null;
}

/** An immersive window that is open now: where it is, and the window to show alone for it. */
export interface ImmersiveOpening {
  key: string;
  hero: string;
}

/**
 * Every immersive window open on this wall, in a stable order: those on the
 * wall itself (shown alone), then every window beside a chat that is on the
 * wall (the chat is shown alone, with its companions beside it).
 */
export function immersiveOpenings(
  root: CommandWallState['root'],
  /** The windows open beside a chat (`workspaceCompanions`). */
  companionsOf: (sessionId: string) => readonly WbPane[],
): ImmersiveOpening[] {
  const out: ImmersiveOpening[] = [];
  const panes = allPanes(root);
  for (const p of panes) if (isImmersivePane(p)) out.push({ key: p.id, hero: p.refId });
  for (const chat of panes) {
    if (chat.kind !== 'chat') continue;
    for (const c of companionsOf(chat.refId)) out.push({ key: c.id, hero: chat.refId });
  }
  return out;
}

/** A new immersion for something just opened: everything held. */
export function immerse(opening: ImmersiveOpening): Immersion {
  return { key: opening.key, hero: opening.hero, mode: true, agents: true, monitors: true };
}

/** The wall as the screen shows it while immersed. Returns `wall` itself when nothing is held. */
export function immersed(wall: CommandWallState, im: Immersion | null): CommandWallState {
  if (!im) return wall;
  const layout = im.mode && wall.layout.mode !== 'focus' ? { ...wall.layout, mode: 'focus' as const } : wall.layout;
  const hero = im.mode ? im.hero : wall.hero;
  const panel = wall.agentPanel ?? { show: true };
  const agentPanel = im.agents && panel.show ? { ...panel, show: false } : wall.agentPanel;
  const dock = im.monitors && (wall.dock.show || wall.dock.simpleShow) ? { ...wall.dock, show: false, simpleShow: false } : wall.dock;
  if (layout === wall.layout && hero === wall.hero && agentPanel === wall.agentPanel && dock === wall.dock) return wall;
  return { ...wall, layout, hero, agentPanel, dock };
}

/** One level deep: the immersed copies are made fresh, their insides are the wall's own. */
function same<T extends object>(a: T | undefined, b: T | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a) as (keyof T)[];
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}

/**
 * A change made to the immersed wall (`next`, from `immersed(wall, im)`),
 * written back to the real wall. What the immersion holds stays as the wall
 * had it, unless the change touched it: that part is the person's choice now,
 * so it is released and saved. Picking another window to show alone ends the
 * immersion, panels and all.
 */
export function settleImmersed(wall: CommandWallState, im: Immersion, next: CommandWallState): { wall: CommandWallState; im: Immersion | null } {
  const shown = immersed(wall, im);
  if (next === shown || same(next, shown)) return { wall, im };
  const shownPanel = shown.agentPanel ?? { show: true };
  const nextPanel = next.agentPanel ?? { show: true };
  const mode = im.mode && next.layout.mode === shown.layout.mode;
  const heroKept = !im.mode || next.hero === shown.hero;
  const agents = im.agents && nextPanel.show === shownPanel.show;
  const monitors = im.monitors && next.dock.show === shown.dock.show && !!next.dock.simpleShow === !!shown.dock.simpleShow;
  // Held parts keep the wall's own objects when the change left them alone, so an unrelated change saves nothing new.
  const real: CommandWallState = {
    ...next,
    layout: !mode ? next.layout : same(next.layout, shown.layout) ? wall.layout : { ...next.layout, mode: wall.layout.mode },
    hero: im.mode && heroKept ? wall.hero : next.hero,
    agentPanel: !agents ? next.agentPanel : same(next.agentPanel, shown.agentPanel) ? wall.agentPanel : { ...nextPanel, show: (wall.agentPanel ?? { show: true }).show },
    dock: !monitors ? next.dock : same(next.dock, shown.dock) ? wall.dock : { ...next.dock, show: wall.dock.show, simpleShow: wall.dock.simpleShow },
  };
  if (!heroKept) return { wall: real, im: null };
  if (mode === im.mode && agents === im.agents && monitors === im.monitors) return { wall: real, im };
  const held = { ...im, mode, agents, monitors };
  return { wall: real, im: held.mode || held.agents || held.monitors ? held : null };
}

/**
 * Follow what is open: a newly opened immersive window starts an immersion
 * (the newest wins). The one
 * being followed closing hands the immersion to another window still open
 * beside the same agent, and ends it when there is none. `seen` is what was
 * open last time, so a window already open when the wall appears never takes
 * the screen by surprise.
 */
export function followOpenings(seen: ReadonlySet<string> | null, open: readonly ImmersiveOpening[], im: Immersion | null): Immersion | null {
  const fresh = seen ? open.filter((o) => !seen.has(o.key)) : [];
  const newest = fresh.at(-1);
  if (newest) return im && im.key === newest.key ? im : immerse(newest);
  if (im && !open.some((o) => o.key === im.key)) {
    const sibling = [...open].reverse().find((o) => o.hero === im.hero);
    return sibling ? { ...im, key: sibling.key } : null;
  }
  return im;
}
