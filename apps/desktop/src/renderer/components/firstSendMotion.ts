import { EASE_OUT } from '../easing.js';
import { reducedMotionQuery } from '../motion.js';

const MOVE_MS = 260;
const FADE_MS = 120;
const composer = (pane: HTMLElement) => pane.querySelector<HTMLElement>('.composer');
const firstPrompt = (pane: HTMLElement) => pane.querySelector<HTMLElement>('.vt-row .msg-user');

type Origin = { box: DOMRect; prompt: DOMRect };

export function captureFirstSend(pane: HTMLElement | null, editor: HTMLElement | null): Origin | null {
  if (!pane?.hasAttribute('data-clean-start') || pane.hasAttribute('data-pane-hidden') || document.hidden) return null;
  const box = composer(pane)?.getBoundingClientRect();
  return box && box.width > 0 && box.height > 0 ? { box, prompt: editor?.getBoundingClientRect() ?? box } : null;
}

export function playFirstSend(pane: HTMLElement, origin: Origin) {
  const dock = composer(pane);
  if (!dock || typeof dock.animate !== 'function') return;
  const reduced = reducedMotionQuery().matches;
  const prompt = firstPrompt(pane);
  const drawer = dock.nextElementSibling instanceof HTMLElement && dock.nextElementSibling.matches('.composer-drawer') ? dock.nextElementSibling : null;
  // Read final geometry before starting any effects. The real layout is already docked.
  const to = dock.getBoundingClientRect();
  const promptTo = prompt?.getBoundingClientRect();
  if (to.width === 0 || to.height === 0) return;
  const move = { duration: MOVE_MS, easing: EASE_OUT };
  const fade = { duration: FADE_MS, easing: EASE_OUT };
  const animations: Animation[] = [];
  let promptAnimation: Animation | undefined;
  if (!reduced) {
    const x = origin.box.left - to.left;
    const y = origin.box.top - to.top;
    const scale = origin.box.width / to.width;
    animations.push(dock.animate([
      { transformOrigin: 'top left', transform: 'translate(' + x + 'px, ' + y + 'px) scaleX(' + scale + ')' },
      { transformOrigin: 'top left', transform: 'none' },
    ], move));
    // The drawer tucked under the card rides along, scaled about the card's corner.
    if (drawer) {
      const d = drawer.getBoundingClientRect();
      const origin = (to.left - d.left) + 'px ' + (to.top - d.top) + 'px';
      animations.push(drawer.animate([
        { transformOrigin: origin, transform: 'translate(' + x + 'px, ' + y + 'px) scaleX(' + scale + ')' },
        { transformOrigin: origin, transform: 'none' },
      ], move));
    }
    if (prompt && promptTo) {
      // A brief blend lets the actual message (including markdown and attachments) take over.
      promptAnimation = prompt.animate([
        { translate: (origin.prompt.left - promptTo.left) + 'px ' + (origin.prompt.top - promptTo.top) + 'px', opacity: 0.55 },
        { translate: 'none', opacity: 1 },
      ], move);
      animations.push(promptAnimation);
    }
  } else {
    for (const element of drawer ? [dock, drawer] : [dock]) animations.push(element.animate([{ opacity: 0.7 }, { opacity: 1 }], fade));
  }
  for (const element of pane.querySelectorAll<HTMLElement>('[data-first-send-chrome], .transcript-column > :not(.vt-list)')) {
    animations.push(element.animate([{ opacity: 0 }, { opacity: 1 }], fade));
  }
  return {
    cancel: () => { for (const animation of animations) animation.cancel(); },
    syncPrompt: () => {
      // The saved prompt can replace the optimistic row before the motion ends.
      // Keep the same timeline instead of jumping or replaying from the center.
      if (!(promptAnimation?.effect instanceof KeyframeEffect) || promptAnimation.playState === 'finished') return;
      const target = firstPrompt(pane);
      if (target && !promptAnimation.effect.target?.isConnected) promptAnimation.effect.target = target;
    },
  };
}
