import { createContext, useContext, useSyncExternalStore } from 'react';
import { useStore } from './store.js';
import { everyPieceOn, localModelHost, localModelRunning, migrateModeChoices, parseSimpleChoices, parseWorkingSteps, simpleShown, stepsFolded, type SimpleChoices, type SimpleContext, type SimpleVisibility, type WorkingSteps } from '@nekko-agent/shared';

/*
 * What shows (decision 0144, spec desktop/show-or-hide-each-piece): one Show or
 * Hide switch per piece of the chat and app, chosen in Settings > Customize >
 * What shows. Kept on this computer and shared by every window. Simple and
 * Detailed are gone; a setup from before is carried over once, so nobody's
 * screen changes.
 */

const CHOICES_KEY = 'nekko.pieces';
/** Before 2026-12-04: the mode and the per-mode choices, read once to carry them over. */
const OLD_MODE_KEY = 'nekko.chatMode';
const OLD_CHOICES_KEY = 'nekko.simpleChoices';
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const notify = () => { for (const l of listeners) l(); };

/** Writes the carried-over choices the first time this build runs. */
function migrated(): string {
  const saved = window.localStorage.getItem(CHOICES_KEY);
  if (saved !== null) return saved;
  const next = JSON.stringify(migrateModeChoices(window.localStorage.getItem(OLD_MODE_KEY) === 'expert', window.localStorage.getItem(OLD_CHOICES_KEY)));
  window.localStorage.setItem(CHOICES_KEY, next);
  return next;
}
const readChoicesRaw = () => {
  try { return migrated(); } catch { return ''; }
};
// One parsed object per saved string, so useSyncExternalStore sees a stable value.
let choicesCache: { raw: string; value: SimpleChoices } = { raw: '', value: {} };
const readChoices = (): SimpleChoices => {
  const raw = readChoicesRaw();
  if (raw !== choicesCache.raw) choicesCache = { raw, value: parseSimpleChoices(raw) };
  return choicesCache.value;
};

/** Static rendering (tests, no window) has nothing saved: every piece shows. */
const SERVER_CHOICES: SimpleChoices = everyPieceOn();

/** The person's Show and Hide choices, and a setter for one piece (null goes back to its default). */
export function useSimpleChoices(): [SimpleChoices, (id: string, v: SimpleVisibility | null) => void] {
  const choices = useSyncExternalStore(subscribe, readChoices, () => SERVER_CHOICES);
  return [choices, setChoice];
}

export function setChoice(id: string, v: SimpleVisibility | null) {
  const next: Record<string, SimpleVisibility> = { ...readChoices() };
  if (v) next[id] = v; else delete next[id];
  try { window.localStorage.setItem(CHOICES_KEY, JSON.stringify(parseSimpleChoices(next))); } catch { /* best effort */ }
  notify();
}

/**
 * Whether this computer was in Detailed before modes went. Read only where an
 * old per-mode state has to pick its side (the Monitors panel's open state),
 * so an upgrade changes nothing on screen.
 */
export function wasDetailed(): boolean {
  try { return window.localStorage.getItem(OLD_MODE_KEY) === 'expert'; } catch { return false; }
}

/** `wasDetailed` for a component; static rendering reads Detailed's side, as it always has. */
export function useWasDetailed(): boolean {
  return useSyncExternalStore(subscribe, wasDetailed, () => true);
}

/** Replaces every choice at once (a setup preset); `{}` puts every piece back to its default. */
export function replaceChoices(next: SimpleChoices) {
  try { window.localStorage.setItem(CHOICES_KEY, JSON.stringify(parseSimpleChoices(next))); } catch { /* best effort */ }
  notify();
}

/** Every piece back to its default. */
export const resetChoices = () => replaceChoices({});

/** Whether a listed piece is on screen now, read once (for menus that mount when opened). */
export function shownNow(id: string, context?: SimpleContext): boolean {
  return typeof window === 'undefined' || simpleShown(id, readChoices(), { localModel: localLoaded, ...context });
}

// Whether a local model is running here or on a connected computer: monitors
// show only then, unless pinned. Read every 10 s, only while something on
// screen is listening.
const localListeners = new Set<() => void>();
let localLoaded = false;
/** The connected computer the hardware monitor follows; null reads this one. */
let localHost: { id: string; name: string; loaded: number } | null = null;
let localTimer: ReturnType<typeof setInterval> | undefined;
const readLocal = () => {
  const linked = (useStore.getState?.().computers ?? []).filter((c) => c.state === 'online' && c.read);
  void Promise.all([
    window.nekko?.engineStatus?.().catch(() => null),
    // Read off over there, or a link that drops, simply counts as no model.
    ...linked.map((c) => window.nekko.computerEngineStatus(c.id).catch(() => null)),
  ]).then(([here, ...connected]) => {
    const next = localModelRunning(here, connected);
    const at = localModelHost(here, connected);
    const host = typeof at === 'number'
      ? { id: linked[at].id, name: linked[at].name, loaded: connected[at]?.resident?.length ?? 0 }
      : null;
    const moved = host?.id !== localHost?.id || host?.loaded !== localHost?.loaded;
    if (moved) localHost = host;
    if (next !== localLoaded || moved) { localLoaded = next; for (const l of localListeners) l(); }
  });
};
const subscribeLocal = (fn: () => void) => {
  localListeners.add(fn);
  if (!localTimer) { readLocal(); localTimer = setInterval(readLocal, 10_000); }
  return () => {
    localListeners.delete(fn);
    if (localListeners.size === 0 && localTimer) { clearInterval(localTimer); localTimer = undefined; }
  };
};

/** Whether a local model is running on this computer or a connected one. */
export function useLocalModelLoaded(): boolean {
  return useSyncExternalStore(subscribeLocal, () => localLoaded, () => false);
}

/** The connected computer a model runs on, when none runs here. */
export function useLocalModelHost() {
  return useSyncExternalStore(subscribeLocal, () => localHost, () => null);
}

/** Whether a listed piece is on screen now. `context` says what is true of this chat. */
export function useShown(id: string, context?: SimpleContext): boolean {
  const [choices] = useSimpleChoices();
  const localModel = useLocalModelLoaded();
  return simpleShown(id, choices, { localModel, ...context });
}

/*
 * Working steps (spec chat/smart-working-steps): Smart, Always show or Always
 * fold, kept on this computer. A setting nobody has chosen is Smart.
 */
const STEPS_KEY = 'nekko.workingSteps';
const readSteps = (): WorkingSteps => {
  try { return parseWorkingSteps(window.localStorage.getItem(STEPS_KEY)); } catch { return parseWorkingSteps(null); }
};

/** The Working steps setting and its setter. */
export function useWorkingSteps(): [WorkingSteps, (next: WorkingSteps) => void] {
  // Static rendering in tests has no window: show every step, as before.
  const steps = useSyncExternalStore(subscribe, readSteps, () => 'show' as const);
  const set = (next: WorkingSteps) => {
    try { window.localStorage.setItem(STEPS_KEY, next); } catch { /* best effort */ }
    notify();
  };
  return [steps, set];
}

/** Whether the chat on screen is work on a project; ChatPane provides it. Outside a chat, steps show. */
export const ProjectChatContext = createContext(true);

/** Whether this chat's working steps start folded, with reasoning out of sight. */
export function useStepsFolded(): boolean {
  const [steps] = useWorkingSteps();
  return stepsFolded(steps, useContext(ProjectChatContext));
}
