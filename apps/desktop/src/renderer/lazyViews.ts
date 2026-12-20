import { createElement, lazy, useState, type ComponentType } from 'react';

/**
 * The views the command view does not need to paint, split out of the entry
 * chunk. Each one is fetched on idle after first paint (`prefetchViews`), so by
 * the time anyone switches tabs the module is already evaluated and React.lazy
 * resolves without suspending: the warm switch stays inside the speed contract.
 */
const loaders = {
  artifacts: () => import('./views/ArtifactsView.js').then((m) => ({ default: m.ArtifactsView })),
  skills: () => import('./views/SkillsView.js').then((m) => ({ default: m.SkillsView })),
  training: () => import('./views/TrainingView.js').then((m) => ({ default: m.TrainingView })),
  workflows: () => import('./views/WorkflowsView.js').then((m) => ({ default: m.WorkflowsView })),
  design: () => import('./views/DesignBoardView.js').then((m) => ({ default: m.DesignBoardView })),
  models: () => import('./views/ModelsWorkspace.js').then((m) => ({ default: m.ModelsWorkspace })),
  git: () => import('./views/GitView.js').then((m) => ({ default: m.GitView })),
  connectors: () => import('./views/ConnectorsView.js').then((m) => ({ default: m.ConnectorsView })),
  plugins: () => import('./views/PluginsView.js').then((m) => ({ default: m.PluginsView })),
  memory: () => import('./views/MemoryView.js').then((m) => ({ default: m.MemoryView })),
  fleet: () => import('./views/FleetView.js').then((m) => ({ default: m.FleetView })),
  settings: () => import('./views/SettingsView.js').then((m) => ({ default: m.SettingsView })),
  onboarding: () => import('./views/OnboardingView.js').then((m) => ({ default: m.OnboardingView })),
};

// A cached import still resolves on a microtask. Throwing that promise on the
// first visit can keep Suspense on its fallback for another ~300 ms.
export function splitView(load: () => Promise<{ default: ComponentType }>) {
  let ready: ComponentType | undefined;
  const Lazy = lazy(load);
  // Chosen once per mount: switching from Lazy to the preloaded component on a later render
  // would be a new element type, so React would remount the open view and drop its state
  // (setup lost the page it was moving to when the idle preload landed mid-wizard).
  const View = () => {
    const [Component] = useState(() => ready ?? Lazy);
    return createElement(Component);
  };
  View.preload = async () => { ready = (await load()).default; };
  return View;
}

export const ArtifactsView = splitView(loaders.artifacts);
export const SkillsView = splitView(loaders.skills);
export const TrainingView = splitView(loaders.training);
export const WorkflowsView = splitView(loaders.workflows);
export const DesignBoardView = splitView(loaders.design);
export const ModelsWorkspace = splitView(loaders.models);
export const GitView = splitView(loaders.git);
export const ConnectorsView = splitView(loaders.connectors);
export const PluginsView = splitView(loaders.plugins);
export const MemoryView = splitView(loaders.memory);
export const FleetView = splitView(loaders.fleet);
export const SettingsView = splitView(loaders.settings);
export const OnboardingView = splitView(loaders.onboarding);

type Idle = (cb: () => void) => void;
const whenIdle: Idle = (cb) => {
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
  if (ric) ric(cb, { timeout: 4000 });
  else setTimeout(cb, 200);
};

let started = false;
const PREFETCH_DELAY_MS = 1500;

/**
 * Fetch every split view, one per idle slice so no single parse blocks input,
 * starting after first paint. Safe to call more than once; a failed load is left
 * for the lazy component to retry (and surface) when the view is opened.
 */
export function prefetchViews(): void {
  if (started) return;
  started = true;
  const queue = [
    ArtifactsView, SkillsView, TrainingView, WorkflowsView, DesignBoardView, ModelsWorkspace,
    GitView, ConnectorsView, PluginsView, MemoryView, FleetView, SettingsView, OnboardingView,
  ];
  const next = () => {
    const view = queue.shift();
    if (!view) return;
    view.preload().catch(() => {}).finally(() => whenIdle(next));
  };
  // Past first paint and the first interactive frames (about 300 ms cold), so the fetches never
  // compete with them. Opening a tab inside this window waits on one local file read at most.
  const start = () => setTimeout(() => whenIdle(next), PREFETCH_DELAY_MS);
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
}
