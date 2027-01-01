import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { isLocalProvider, type ProviderConfig } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { hasAppChrome } from '../chrome.js';
import { CloudIcon, ComputerIcon } from '../icons.js';
import { ModelsView } from './ModelsView.js';
import { ModelServerView } from './ModelServerView.js';
import { SystemModels } from '../components/engine/SystemModels.js';
import { Engines } from '../components/engine/Engines.js';
import { ComputerModels } from '../components/engine/ComputerModels.js';
import { thisComputerName } from '../components/ComputerChip.js';
import { QuietTabs } from '../components/primitives/Quiet.js';
import { FirstLocalModel } from '../components/engine/FirstLocalModel.js';
import { forwardWheelToContent } from '../railWheel.js';
import { reducedMotionQuery } from '../motion.js';
import { tx, useTexts, msg } from '../texts.js';

/**
 * The page's sections in reading order, as the side menu lists them. Each
 * target carries `data-models-section` with its id; the local ones below the
 * heading only exist on the full local page, not the first-model screen.
 */
export const MODELS_SECTIONS = [
  { id: 'cloud', label: msg('Cloud providers'), Icon: CloudIcon },
  { id: 'local', label: msg('Local model server'), Icon: ComputerIcon },
  { id: 'engines', label: msg('Engines'), parent: 'local' },
  { id: 'system', label: msg('System models'), parent: 'local' },
  { id: 'library', label: msg('Models'), parent: 'local' },
  { id: 'connections', label: msg('Connected servers'), parent: 'local' },
] as const;
export type ModelsSectionId = (typeof MODELS_SECTIONS)[number]['id'];

/** The section at the top of `scroller`, or the last one once it is scrolled to the end. */
export function activeModelsSection(scroller: HTMLElement): ModelsSectionId {
  const targets = [...scroller.querySelectorAll<HTMLElement>('[data-models-section]')];
  if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) return (targets.at(-1)?.dataset.modelsSection ?? 'cloud') as ModelsSectionId;
  const top = scroller.getBoundingClientRect().top + 24;
  let cur = 'cloud';
  for (const t of targets) if (t.getBoundingClientRect().top <= top) cur = t.dataset.modelsSection!;
  return cur as ModelsSectionId;
}

/**
 * Cloud and local models on one scrolling page, Cloud first, with a side menu
 * that jumps to either and to the local page's own sections. Moving between
 * the `modelserver` and `models` destinations scrolls that section into view.
 * The local section holds the first-local-model guided screen when this
 * machine has no model yet, so the cloud list stays visible.
 */
export function ModelsWorkspace() {
  useTexts();
  const view = useStore((s) => s.view);
  const firstRun = useFirstLocalModel();
  const showAll = useCallback(() => firstRun.set(false), [firstRun.set]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<ModelsSectionId>('cloud');
  // A requested anchor can be clamped at the page end or land on a fractional
  // pixel. Keep its selection until the user takes over scrolling.
  const jumping = useRef(false);
  const releaseJump = () => { jumping.current = false; };
  const goTo = useCallback((to: ModelsSectionId) => {
    // A local section that is not on screen (behind a model's own page)
    // lands on Local's heading instead.
    const find = (id: string) => scrollRef.current?.querySelector<HTMLElement>(`[data-models-section="${id}"]`);
    const id = find(to) ? to : 'local';
    const target = find(id);
    if (!target) return;
    // A folded section (Engines, System models) opens when asked for by name.
    if (target instanceof HTMLDetailsElement) target.open = true;
    setActive(id);
    jumping.current = true;
    target.scrollIntoView?.({ behavior: reducedMotionQuery().matches ? 'auto' : 'smooth', block: 'start' });
  }, []);
  // Section spy: it measures the page, so at most once a frame, not per scroll event.
  const spyFrame = useRef(0);
  const onScroll = () => {
    if (jumping.current) return;
    if (spyFrame.current) return;
    spyFrame.current = requestAnimationFrame(() => {
      spyFrame.current = 0;
      if (scrollRef.current && !jumping.current) setActive(activeModelsSection(scrollRef.current));
    });
  };
  // Arriving opens at the top; a later move between the two destinations
  // (the command palette, a voice command) scrolls to its section. Comparing
  // views, not counting runs: StrictMode runs this effect twice on arrival.
  const shown = useRef(view);
  useEffect(() => {
    if (shown.current !== view) goTo(view === 'modelserver' ? 'local' : 'cloud');
    shown.current = view;
  }, [view, goTo]);
  // A request from elsewhere (Developer settings, the engine line) for one section.
  const modelsJump = useStore((s) => s.modelsJump);
  useEffect(() => {
    if (!modelsJump) return;
    const id = MODELS_SECTIONS.find((s) => s.id === modelsJump)?.id;
    useStore.getState().clearModelsJump();
    // After the page has laid out its sections.
    if (id) requestAnimationFrame(() => goTo(id));
  }, [modelsJump, goTo]);
  const computers = useStore((s) => s.computers);
  const computer = useStore((s) => s.computers.find((c) => c.id === s.modelsComputer));
  const fullLocal = firstRun.value === false && !computer;
  // A change of engine re-reads the model server below it, which offers that engine's models.
  const [engineEpoch, engineChanged] = useReducer((n: number) => n + 1, 0);
  return <div className="models-layout" onWheel={(e) => { releaseJump(); forwardWheelToContent(e, scrollRef.current); }}>
    <aside className="models-rail">
      {!hasAppChrome && <h1 className="view-title">{tx('Models')}</h1>}
      <nav aria-label={tx('Models sections')} className="models-navigation">
        {MODELS_SECTIONS.filter((s) => !('parent' in s) || (!computer && (s.id === 'engines' || s.id === 'system')) || fullLocal).map((s) => (
          <button
            key={s.id}
            type="button"
            className={'parent' in s ? 'settings-nav-item models-nav-sub' : 'settings-nav-item models-nav-main'}
            aria-current={active === s.id ? 'true' : undefined}
            onClick={() => goTo(s.id)}
          >
            {'Icon' in s && <s.Icon className="h-4 w-4 shrink-0" />}{tx(s.label)}
          </button>
        ))}
      </nav>
    </aside>
    <div ref={scrollRef} className="models-workspace" onScroll={onScroll}
      onWheel={releaseJump} onTouchStart={releaseJump} onPointerDown={releaseJump}
      onKeyDown={(event) => {
        if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) releaseJump();
      }}
    >
      <section data-models-section="cloud" className="models-section models-section-cloud" aria-labelledby="models-cloud-title">
        <h2 id="models-cloud-title" className="models-section-heading"><CloudIcon className="h-6 w-6 shrink-0" /> {tx('Cloud providers')}</h2>
        <ModelsView />
      </section>
      <section data-models-section="local" className="models-section models-section-local" aria-labelledby="models-local-title">
        <h2 id="models-local-title" className="models-section-heading"><ComputerIcon className="h-6 w-6 shrink-0" /> {tx('Local model server')}</h2>
          {computers.length > 0 && <QuietTabs role="radiogroup" label={tx('Computer whose models to manage')} className="mb-(--q-group)" value={computer?.id ?? ''}
            onChange={(id) => useStore.setState({ modelsComputer: id || null })}
            items={[{ value: '', label: thisComputerName() }, ...computers.map((c) => ({ value: c.id, label: c.name, hint: c.state === 'online' ? undefined : tx('Offline') }))]} />}
          {computer ? <ComputerModels computer={computer} /> : <>
        {/* Engines, System models and the Model server below read as one stack of panels. */}
        <div className={`${firstRun.value === false ? 'mb-(--q-group)' : 'mb-(--q-section)'} space-y-(--q-group)`}><Engines onChanged={engineChanged} /><SystemModels /></div>
        {firstRun.value === null ? null : firstRun.value ? <FirstLocalModel onShowAll={showAll} /> : <>
          <ModelServerView embedded engineEpoch={engineEpoch} />
          <div data-models-section="connections" className="models-local-connections">
            <h3 className="models-section-title">{tx('Connected servers')}</h3>
            <ModelsView localOnly />
          </div>
        </>}
        </>}
      </section>
    </div>
  </div>;
}

export function guideFirstModel(providers: Pick<ProviderConfig, 'enabled' | 'kind'>[], models: unknown[]): boolean {
  return models.length === 0 && !providers.some((p) => p.enabled && p.kind !== 'llamacpp' && isLocalProvider(p.kind));
}

/**
 * Whether this person has never run a model here: no model on disk (borrowed
 * folders count) and no local server of their own connected. Decided once per
 * visit, so the guided screen does not vanish the moment its download lands.
 * `null` while the engine answers, so the full page never flashes first.
 */
function useFirstLocalModel() {
  const [value, set] = useState<boolean | null>(null);
  // Settings > Developer's First local model shows the guided screen whatever is installed.
  const forced = useStore((s) => s.devState === 'firstLocalModel');
  useEffect(() => {
    if (forced) { set(true); return; }
    let live = true;
    window.nekko.engineModels()
      .then((models) => { if (live) set(guideFirstModel(useStore.getState().providers, models)); })
      .catch(() => { if (live) set(false); });
    return () => { live = false; };
  }, [forced]);
  return { value, set };
}
