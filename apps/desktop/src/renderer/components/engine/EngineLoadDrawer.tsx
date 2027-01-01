import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { AirllmCompression, EngineBackend, EngineMemory, EngineLoadPreset, GpuFit, LoadParams, LocalModel, PlacementPlan, Recommendation, SplitPreset } from '@nekko-agent/shared';
import { engineDraftsByDefault, engineKvDefault } from '@nekko-agent/shared';
import { Toggle } from '../primitives/index.js';
import { formatBytes, formatTokens } from '../runtimes/verdict.js';
import { useStore } from '../../store.js';
import { Shown } from '../ModeViews.js';
import { LoadMemoryMeter, useLoadPlacement } from './LoadMemoryMeter.js';
import { ModelAllocationBar } from './ModelAllocationBar.js';
import { EnginePicker } from './EnginePicker.js';
import { dflash2DraftName, draftModelCandidates, isStockDflash2Target } from './draftModels.js';
import {
  KEEP_LABELS,
  PRECISIONS,
  SESSION_STOPS,
  contextPerSession,
  contextStops,
  differsFromLoaded,
  expertCacheMiB,
  fromPreset,
  fromRecommendation,
  hasTables,
  isMoe,
  keepOf,
  keepParams,
  matchesRecommendation,
  precisionOf,
  runOnOf,
  sessionsOf,
  toPlacementRequest,
  type RunOn,
} from './loadSettings.js';
import { tx, useTexts, msg } from '../../texts.js';

/**
 * One model's load settings, laid out for someone who does not know how models
 * work: what it will use (the meter), one button that picks the fastest setup
 * that fits, then where it runs and how much it remembers, with everything else
 * folded under More controls and Expert.
 *
 * There is one state, the `LoadParams` the engine launches with. For GGUF, the meter is
 * the placement planner's answer for those parameters
 * (`crates/nekko-engine/src/placement.rs`), and the launch passes the
 * placement explicitly with `--fit off`, so what loads is what the meter showed.
 * It deliberately predicts memory, never tokens per second: we can measure the
 * one and would be inventing the other.
 */

// Library presets share an index file; finish earlier writes before later edits.
let presetWrites = Promise.resolve();

export function EngineLoadDrawer({
  providerId,
  model,
  loadedParams,
  autoloaded = false,
  onToggleAutoload,
  onFetchCompanions,
  onDone,
  onClose,
  initialSurface = 'simple',
  attached = false,
  memory,
  airllmBackend,
  hideEngine = false,
  savePreset,
}: {
  /** The model's setup row above already shows (and picks) its engine. */
  hideEngine?: boolean;
  savePreset?: (id: string, patch: EngineLoadPreset) => Promise<void>;
  providerId: string;
  model: LocalModel & { loaded: boolean; gpuFit?: GpuFit };
  /** What the running copy was loaded with, when the engine says. */
  loadedParams?: LoadParams;
  /** In the list loaded when the engine starts. */
  autoloaded?: boolean;
  onToggleAutoload?: (on: boolean) => void;
  /** Fetch the projector and config sidecars this model's repo ships. */
  onFetchCompanions?: () => void;
  onDone: () => void;
  onClose: () => void;
  /** A jump from "where does it run" opens with More controls unfolded. */
  initialSurface?: 'simple' | 'advanced';
  /** The installed card already supplies the name and outer surface. */
  attached?: boolean;
  memory?: EngineMemory;
  /** The AirLLM build's backend: compression needs NVIDIA (`cuda`), so a Mac (`metal`) gets no Compression row. */
  airllmBackend?: EngineBackend;
}) {
  useTexts();
  const pushToast = useStore((s) => s.pushToast);
  const saved = useMemo(() => fromPreset(model.preset), [model.preset]);
  const [params, setParams] = useState<LoadParams>(saved.params);
  const [split, setSplit] = useState<SplitPreset>(saved.split);
  // The model's setup row (engine and draft) saves outside this drawer: take its picks, so a later edit here never writes the old ones back.
  useEffect(() => {
    setParams((p) => ({ ...p, engine: saved.params.engine, draftModelId: saved.params.draftModelId, speculative: saved.params.speculative }));
  }, [saved.params.engine, saved.params.draftModelId, saved.params.speculative]);
  const { plan, hardware, pending, previous } = useLoadPlacement(providerId, model, params);
  const [rec, setRec] = useState<Recommendation | null>(null);
  const [applied, setApplied] = useState(false);
  const [more, setMore] = useState(initialSurface === 'advanced');
  const [expert, setExpert] = useState(false);
  const [loading, setLoading] = useState(false);
  const layers = model.layers;
  const moe = isMoe(model);
  const mlx = model.format === 'mlx';
  // AirLLM streams layers from disk: none of llama.cpp's placement or memory controls apply.
  const air = model.format === 'safetensors';
  // A Basalt pack carries its weights, tokenizer and drafter, and Basalt sets its own placement.
  const basalt = model.format === 'basalt';
  const contextId = useId();
  const recommendedContext = rec?.request.contextTokens;
  const stops = useMemo(() => contextStops(model.maxContext, recommendedContext), [model.maxContext, recommendedContext]);

  const edits = useRef(0);
  const [saveFailed, setSaveFailed] = useState(false);
  const failedChanges = useRef<EngineLoadPreset | undefined>(undefined);
  const configure = (next: LoadParams, nextSplit = split, changes: Partial<LoadParams> = {}) => {
    const revision = ++edits.current;
    setParams(next);
    setSplit(nextSplit);
    setSaveFailed(false);
    let patch: EngineLoadPreset;
    let write: Promise<unknown>;
    if (savePreset) {
      // Keep unsaved drawer settings (including a previewed recommendation), but
      // only touch setup picks when this edit explicitly changes them.
      const { engine: _engine, draftModelId: _draft, speculative: _speculative, ...settings } = next;
      patch = {
        ...failedChanges.current,
        ...Object.fromEntries(Object.entries(settings).filter(([key, value]) => {
          const field = key as keyof LoadParams;
          return value !== saved.params[field] || value !== params[field];
        })),
        ...(nextSplit !== saved.split || nextSplit !== split ? { splitPreset: nextSplit } : {}),
        ...changes,
      };
      write = savePreset(model.id, patch);
    } else {
      patch = { ...next, splitPreset: nextSplit };
      write = presetWrites.then(() => window.nekko.engineSaveModelPreset(model.id, patch));
      presetWrites = write.then(() => {}, () => {});
    }
    void write.then(() => {
      if (edits.current === revision) {
        failedChanges.current = undefined;
        onDone();
      }
    }, () => {
      if (edits.current === revision) {
        if (savePreset) failedChanges.current = patch;
        setSaveFailed(true);
        pushToast('error', tx('Couldn’t save settings for {model}.', { model: model.name }));
      }
    });
  };
  const patch = (p: Partial<LoadParams>, nextSplit = split) => configure({ ...params, ...p }, nextSplit, p);
  const patchCustom = (p: Partial<LoadParams>) => patch(p, 'custom');
  const applyRecommendation = (r: Recommendation, persist = true) => {
    const next = fromRecommendation(r.request, model, params);
    const nextSplit = r.request.runOn === 'hybrid' ? 'fill' : 'custom';
    if (persist) configure(next, nextSplit);
    else { setParams(next); setSplit(nextSplit); }
    setApplied(true);
  };

  // The recommendation, once per open. With no saved settings it is applied
  // straight away, so a model opened for the first time shows a setup that fits.
  useEffect(() => {
    if (mlx || air || basalt) return; // The placement planner doesn't model the MLX, AirLLM or Basalt runtimes.
    let live = true;
    window.nekko
      .runtimeRecommend(providerId, model.id, { goal: 'speed' })
      .then((r) => {
        if (!live || !r || r.plan.verdict === 'unknown' || r.plan.verdict === 'wont-load') return;
        setRec(r);
        if (!model.preset && !edits.current) applyRecommendation(r, false);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
    // Re-solving on every params change would chase the user's own edits.
  }, [providerId, model.id, mlx, air, basalt]);

  const runOn = runOnOf(params, layers);
  const unified = hardware?.unified ?? false;
  const noGpu = model.gpuFit === 'cpu' || (hardware !== null && hardware.deviceName === null);
  const matches = matchesRecommendation(params, rec?.request, layers);
  const stale = model.loaded && !!loadedParams && differsFromLoaded(params, loadedParams);

  const setRunOn = (r: RunOn) => {
    patchCustom(
      r === 'gpu'
        ? { gpuLayers: layers ?? 999, cpuMoeLayers: undefined, cpuFfnLayers: undefined, kvOnGpu: undefined, moeCacheMiB: undefined }
        : r === 'cpu'
          ? { gpuLayers: 0, cpuMoeLayers: undefined, cpuFfnLayers: undefined, moeCacheMiB: undefined }
          : { gpuLayers: Math.max(1, Math.floor((layers ?? 40) / 2)), cpuMoeLayers: undefined, cpuFfnLayers: undefined },
    );
  };

  const pickPreset = async (p: SplitPreset) => {
    const full = { gpuLayers: layers ?? 999, cpuMoeLayers: undefined, cpuFfnLayers: undefined, kvOnGpu: undefined, moeCacheMiB: undefined };
    const revision = edits.current;
    if (p === 'custom') return patch({ cpuMoeLayers: undefined, cpuFfnLayers: undefined, moeCacheMiB: undefined, kvOnGpu: undefined }, p);
    if (p === 'context-ram') return patch({ ...full, kvOnGpu: false }, p);
    if (p === 'experts') {
      const next = { ...params, ...full, cpuMoeLayers: layers, lazyTables: hasTables(model) ? true : params.lazyTables };
      const placed = await window.nekko.runtimePlace(providerId, model.id, toPlacementRequest(next, model)).catch(() => null);
      if (edits.current === revision) configure({ ...next, moeCacheMiB: placed ? expertCacheMiB(placed, model) : undefined }, p);
      return;
    }
    const goal = p === 'coding' ? 'context' : 'fill';
    const r = await window.nekko
      .runtimeRecommend(providerId, model.id, { goal, request: { ...toPlacementRequest({ ...params, ...full }, model), runOn: 'hybrid' } })
      .catch(() => null);
    if (!r || r.plan.verdict === 'unknown' || r.plan.verdict === 'wont-load') return pushToast('error', tx("Couldn't work out a split that fits."));
    if (edits.current === revision) {
      const changes = p === 'coding' ? { speculative: undefined } : {};
      configure({ ...fromRecommendation(r.request, model, params), ...changes }, p, changes);
    }
  };

  const load = async () => {
    setLoading(true);
    const req = window.nekko
      .runtimeLoad(providerId, model.id, params)
      .catch((e: Error) => ({ ok: false, message: e.message }));
    // Refresh now so the "In memory" block gains its loading row while the
    // file is still streaming in, not when it has already landed.
    onDone();
    const res = await req;
    setLoading(false);
    pushToast(res.ok ? 'success' : 'error', res.message ?? (res.ok ? tx('Loaded.') : tx("Couldn't load the model.")));
    if (res.ok) {
      onDone();
      onClose();
    }
  };

  const perSession = contextPerSession(params);
  const sessions = sessionsOf(params);
  const ctxIndex = Math.max(0, stops.indexOf(nearest(stops, perSession)));
  const recommendedIndex = recommendedContext === undefined ? -1 : stops.indexOf(recommendedContext);
  const showRecommendationTick = recommendedIndex >= 0 && recommendedIndex !== ctxIndex;
  const stopPosition = (index: number) => `${100 * index / Math.max(1, stops.length - 1)}%`;
  const setContext = (perSessionTokens: number) => {
    patch({ contextTokens: perSessionTokens * sessions }, split === 'coding' ? 'custom' : split);
  };
  const setSessions = (n: number) => patch({ contextTokens: perSession * n, parallelSlots: n > 1 ? n : undefined });
  const keep = keepOf(params);

  if (basalt) {
    return (
      <div className={attached ? undefined : 'mt-2 rounded-xl border border-line p-4'} data-engine-load-drawer data-basalt-pack>
        {!attached && <div className="min-w-0">
          <p className="truncate text-sm font-medium">{model.name}</p>
          <p className="text-xs text-ink-faint">{tx('Basalt pack')} · {formatBytes(model.sizeBytes)}</p>
        </div>}
        <p className="mt-3 text-xs text-ink-faint" data-basalt-note>
          {tx('Runs on Basalt, which needs an RTX 50 series card. The pack holds its own weights, tokenizer and drafter, so there is nothing to place or tune here.')}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button className="btn btn-primary py-1 text-xs" onClick={load} disabled={loading} data-load>
            {loading ? tx('Loading…') : model.loaded ? tx('Reload') : tx('Load model')}
          </button>
          <button className="btn btn-ghost py-1 text-xs" onClick={onClose}>{tx('Close')}</button>
        </div>
      </div>
    );
  }

  return (
    <div className={attached ? undefined : 'mt-2 rounded-xl border border-line p-4'} data-engine-load-drawer>
      <div className="flex flex-wrap items-start justify-end gap-2">
        {!attached && (
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{model.name}</p>
            <p className="text-xs text-ink-faint">
              {[
                model.parameterSize,
                model.quantization,
                moe && model.weightLayout?.experts && tx('{n} experts', { n: model.weightLayout.experts }),
                model.maxContext && tx('{tokens} max', { tokens: formatTokens(model.maxContext) }),
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
        )}
        {plan && plan.verdict !== 'unknown' && <VerdictChip plan={plan} />}
      </div>

      {!hideEngine ? <EnginePicker format={model.format === 'basalt' ? undefined : model.format}>
        {air && <AirllmNote />}
      </EnginePicker> : air && <AirllmNote />}

      {air && airllmBackend === 'cuda' && (
        <Section
          title={tx('Compression')}
          hint={tx('Smaller layers read from disk faster and need less free disk, at some cost in quality. Each choice is split once.')}
          control={
            <SegTabs<AirllmCompression>
              label={tx('Compression')}
              options={[{ id: 'none', label: tx('None') }, { id: '8bit', label: '8-bit' }, { id: '4bit', label: '4-bit' }]}
              value={params.airllmCompression ?? 'none'}
              onChange={(c) => patch({ airllmCompression: c === 'none' ? undefined : c })}
              data="compression"
            />
          }
        />
      )}

      {air ? null : attached ? <ModelAllocationBar model={model} plan={plan} params={params} pending={pending} previous={previous} memory={memory} />
        : <LoadMemoryMeter model={model} plan={plan} params={params} pending={pending} previous={previous} />}

      <div className="mt-3" data-context-control>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <label htmlFor={contextId} className="text-xs font-medium">
            {tx('Context')} {matches.context && <RecommendedTag />}
          </label>
          <div className="flex flex-wrap items-center gap-x-2">
            <span className="font-mono text-2xs" data-context-label>
              {tx('{tokens} per session', { tokens: formatTokens(perSession) })}{sessions > 1 ? ` · ${tx('{tokens} total', { tokens: formatTokens(perSession * sessions) })}` : ''}
            </span>
            {recommendedContext !== undefined && <button type="button" data-context-reset className="btn btn-ghost cursor-pointer px-2 py-0.5 text-2xs"
              aria-label={tx('Reset context to recommended')} title={tx('Reset context only; other settings stay as set')}
              disabled={perSession === recommendedContext} onClick={() => setContext(recommendedContext)}>{tx('Reset')}</button>}
          </div>
        </div>
        <div className="model-context-range" style={{ '--context-stop': stopPosition(ctxIndex),
          '--context-recommended': showRecommendationTick ? stopPosition(recommendedIndex) : undefined } as CSSProperties}>
          <div className="model-context-range__track" aria-hidden="true"><i /><i /><i />
            {showRecommendationTick && <span className="model-context-range__marker" />}
          </div>
          <input id={contextId} type="range" min={0} max={stops.length - 1} step={1} value={ctxIndex}
            disabled={stops.length === 1} aria-valuetext={tx('{tokens} tokens per session', { tokens: formatTokens(perSession) })}
            aria-describedby={recommendedIndex >= 0 ? `${contextId}-recommendation` : undefined}
            onChange={(e) => setContext(stops[Number(e.target.value)])} />
        </div>
        <div className="flex flex-wrap justify-between gap-x-2 gap-y-1 text-2xs text-ink-faint">
          <span>{formatTokens(stops[0])}</span>
          {recommendedIndex >= 0 && <span id={`${contextId}-recommendation`} data-context-recommendation className="text-accent">
            {tx('Recommended: {tokens}', { tokens: formatTokens(recommendedContext!) })}
          </span>}
          <span>{formatTokens(stops[stops.length - 1])}{model.maxContext ? tx(' (model max)') : ''}</span>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-ink-faint">
          {tx('Context is used for the content your model reads. Roughly: a book is 100k tokens, a picture can be 250–2,000, a codebase can be 10k–1M+, and a 1–2 paragraph prompt is about 100–300. Counts vary by model and input.')}
        </p>
      </div>

      {!air && (!attached || rec) && <div className="mt-3">
        <button
          className="btn btn-outline text-xs"
          title={rec ? undefined : tx('A fitting recommendation is unavailable')}
          onClick={() => rec && applyRecommendation(rec)}
          disabled={!rec}
          data-recommend
        >
          {tx('Use recommended settings')}
        </button>
        {applied && rec && (
          <div className="mt-2 rounded-lg border px-3 py-2" style={{ borderColor: 'color-mix(in srgb, var(--accent) 35%, transparent)', background: 'var(--accent-soft)' }}>
            <p className="text-xs font-medium">{tx('What this chose')}</p>
            <div className="mt-1 space-y-1">
              {rec.why.map((w) => (
                <div key={w.field} className="flex gap-3 text-xs">
                  <span className="w-32 shrink-0 text-ink-faint">{w.field}</span>
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{w.value}.</span> {w.sentence}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>}

      {air ? null : mlx ? (!attached &&
        <Section title={tx('Run on')} hint={tx('MLX models live on the GPU; a Mac shares one memory pool between it and the CPU.')} />
      ) : unified ? (!attached &&
        <Section
          title={tx('Run on')}
          hint={tx('Your Mac shares one pool of memory between the GPU and the CPU, so there is nothing to split. The model runs on the GPU.')}
        />
      ) : (
        <Section
          title={tx('Run on')}
          recommended={matches.runOn}
          hint={
            runOn === 'gpu'
              ? tx('GPU only: the whole model lives in graphics memory. Fastest, when it fits.')
              : runOn === 'hybrid'
                ? tx('Hybrid: the graphics card and system memory share the model, so bigger models fit. Choose how below.')
                : tx('CPU only is on (set under Expert). Pick GPU only or Hybrid to use the graphics card.')
          }
          control={
            <SegTabs
              label={tx('Run on')}
              options={[
                { id: 'gpu', label: tx('GPU only'), disabled: noGpu, title: noGpu ? tx('No GPU on this machine') : undefined },
                { id: 'hybrid', label: tx('Hybrid'), disabled: noGpu, title: noGpu ? tx('No GPU on this machine') : undefined },
              ]}
              value={runOn === 'cpu' ? null : runOn}
              onChange={(r) => setRunOn(r)}
              data="run-on"
            />
          }
        />
      )}

      {runOn === 'hybrid' && !unified && !mlx && !air && (
        <div className="mt-3 rounded-lg border p-3" style={{ borderColor: 'var(--line)' }} data-split>
          <p className="text-xs font-medium">{tx('How to split it')}</p>
          <p className="text-xs text-ink-faint">
            {tx('Ready-made ways to share the work between the graphics card and system memory. Custom lets you set it by hand.')}
          </p>
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {splitPresets(moe, hasTables(model)).map((p) => (
              <button
                key={p.id}
                className="flex min-h-[44px] flex-col gap-0.5 rounded-lg border px-3 py-2 text-left disabled:opacity-45"
                style={
                  split === p.id
                    ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)' }
                    : { borderColor: 'var(--line)' }
                }
                aria-pressed={split === p.id}
                onClick={() => void pickPreset(p.id)}
                data-preset={p.id === 'custom' ? undefined : p.id}
                data-split-option={p.id}
              >
                <span className="text-xs font-medium">{p.label}</span>
                <span className="text-xs text-ink-faint">{p.hint}</span>
              </button>
            ))}
          </div>
          {split === 'custom' && layers ? (
            <div className="mt-3">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="engine-gpu-layers">{tx('Layers on the graphics card')}</label>
                <span className="font-mono text-2xs text-ink-faint">
                  {tx('{n} of {total}', { n: params.gpuLayers ?? layers, total: layers })}
                </span>
              </div>
              <input
                id="engine-gpu-layers"
                type="range"
                className="mt-1 w-full"
                min={1}
                max={layers}
                value={params.gpuLayers ?? layers}
                onChange={(e) => patchCustom({ gpuLayers: Number(e.target.value) })}
              />
              <p className="text-xs text-ink-faint">
                {tx('A model is a stack of layers. Each one on the graphics card makes it faster and uses more graphics memory.')}
              </p>
            </div>
          ) : null}
        </div>
      )}

      {!air && <div className="mt-4 rounded-lg border" style={{ borderColor: 'var(--line)' }}>
        <Fold label={tx('More controls')} open={more} onToggle={() => setMore((v) => !v)} id="more" />
        {more && (
          <div className="space-y-4 border-t px-3 pb-3 pt-3" style={{ borderColor: 'var(--line)' }}>
            <Slider
              id="engine-sessions"
              label={tx('Sessions at once')}
              recommended={matches.sessions}
              value={Math.max(0, SESSION_STOPS.indexOf(nearest(SESSION_STOPS, sessions)))}
              max={SESSION_STOPS.length - 1}
              readout={sessions === 1 ? tx('1 session') : tx('{n} sessions', { n: sessions })}
              ends={['1', rec ? tx('Recommended here: {n}', { n: rec.request.sessions }) : '', '8']}
              onChange={(i) => setSessions(SESSION_STOPS[i])}
              hint={`${tx('How many chats or agents can get answers at the same time. Adding sessions increases the total context and can slow replies.')}${sessions > 1 ? ` ${tx('Each of the {n} gets {tokens}.', { n: sessions, tokens: formatTokens(perSession) })}` : ''}`}
            />
            <Slider
              id="engine-precision"
              label={tx('Memory precision')}
              recommended={matches.precision}
              value={precisionOf(params)}
              max={PRECISIONS.length - 1}
              readout={`${PRECISIONS[precisionOf(params)].label} (${params.kvCacheDtype ?? engineKvDefault()})`}
              ends={['Full', '', 'Smallest']}
              onChange={(i) => patch({ kvCacheDtype: PRECISIONS[i].dtype })}
              hint={`${tx('How exactly the model stores what it has read so far. Standard takes half the memory of Full, replies a little faster and gave the same answers in our tests.')}${precisionOf(params) === 2 ? ` ${tx('Compact fits the most context, but long replies can drift from Full: best kept for chat.')}` : ''}`}
            />
            <Slider
              id="engine-keep"
              label={tx('Keep in memory')}
              value={keep}
              max={2}
              readout={KEEP_LABELS[keep]}
              ends={KEEP_LABELS}
              onChange={(i) => patch(keepParams(i))}
              hint={`${
                keep === 0
                  ? tx('Loads the model when a chat needs it and lets it go after it sits idle, so memory comes back to your other apps.')
                  : keep === 1
                    ? tx('Keeps the model ready after the first load, so the next reply starts instantly.')
                    : tx('Keeps it ready and stops the computer from ever swapping it out, so nothing stalls after a quiet spell. Holds a full copy in system memory.')
              } ${tx('This uses system memory, but it does not move the work off your graphics card: the GPU still does the thinking.')}`}
            />

            <Shown id="engine"><div className="rounded-lg border" style={{ borderColor: 'var(--line)' }}>
              <Fold label={tx('Expert')} open={expert} onToggle={() => setExpert((v) => !v)} id="expert" />
              {expert && (
                <ExpertControls
                  model={model}
                  params={params}
                  runOn={runOn}
                  unified={unified}
                  onChange={patch}
                  onChangePlacement={patchCustom}
                />
              )}
            </div></Shown>
          </div>
        )}
      </div>}

      {(onToggleAutoload || (model.modality === 'vision' && !model.hasProjector && onFetchCompanions)) && (
        <div className="mt-3 space-y-2 rounded-lg border px-3 py-2" style={{ borderColor: 'var(--line)' }}>
          {onToggleAutoload && (
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs">{tx('Load when the engine starts')}</p>
                <p className="text-2xs text-ink-faint">{tx('Comes up with these saved settings every time the engine does.')}</p>
              </div>
              <Toggle value={autoloaded} onChange={onToggleAutoload} label={tx('Load when the engine starts')} />
            </div>
          )}
          {model.modality === 'vision' && !model.hasProjector && onFetchCompanions && (
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs">{tx('Projector file missing')}</p>
                <p className="text-2xs text-ink-faint">
                  {tx('This model can read images only with its mmproj-*.gguf beside it. Text works either way.')}
                </p>
              </div>
              <button className="btn btn-outline shrink-0 py-1 text-xs" onClick={onFetchCompanions}>
                {tx('Fetch it')}
              </button>
            </div>
          )}
        </div>
      )}

      {isStockDflash2Target(model) && <DraftModelRow model={model} value={params.speculative === false ? undefined : params.draftModelId}
        byDefault={params.speculative !== false && model.format !== 'mlx' && engineDraftsByDefault()}
        onChange={(id) => patch({ draftModelId: id, ...(id ? { speculative: undefined } : {}) })} />}
      <p className="mt-4 text-2xs text-ink-faint">{saveFailed ? tx('Settings not saved.') : tx('Changes are saved for this model.')}</p>
      {stale && (
        <p className="mt-4 text-2xs text-ink-faint" data-stale>
          {tx('The loaded model still runs with its earlier settings. Reload to use these now.')}
        </p>
      )}
      <div className={`mt-2 flex flex-wrap items-center gap-2`}>
        <button className="btn btn-primary py-1 text-xs" onClick={load} disabled={loading} data-load>
          {loading ? tx('Loading…') : model.loaded ? tx('Reload with these settings') : tx('Load model')}
        </button>
        {saveFailed && <button className="btn btn-outline py-1 text-xs" onClick={() => configure(params)}>{tx('Retry save')}</button>}
        <button className="btn btn-ghost py-1 text-xs" onClick={onClose}>
          {tx('Close')}
        </button>
      </div>
    </div>
  );
}

function splitPresets(moe: boolean, tables: boolean): Array<{ id: SplitPreset; label: string; hint: string }> {
  const list: Array<{ id: SplitPreset; label: string; hint: string }> = [
    { id: 'custom', label: tx('Custom'), hint: tx('Choose how many layers go on the graphics card.') },
    moe
      ? { id: 'fill', label: tx('Fill the GPU, rest in RAM'), hint: tx('As many experts on the graphics card as fit at this context; the rest wait in system memory. The fastest hybrid.') }
      : { id: 'fill', label: tx('Attention on GPU, the rest in RAM'), hint: tx('Keeps the attention math and the context on the graphics card and moves the bulky feed-forward part of some layers to system memory.') },
  ];
  if (moe) {
    list.push(
      { id: 'experts', label: tx('All experts in RAM'), hint: tx('Only the core sits on the graphics card, leaving the most room for context. A small cache keeps the busiest experts on the GPU.') },
      {
        id: 'coding',
        label: tx('Long coding sessions'),
        hint: tables
          ? tx('Experts in RAM, the lookup table on your SSD, the most context in compact memory, and repeated code guessed ahead.')
          : tx('Experts in RAM, the most context in compact memory, and repeated code guessed ahead.'),
      },
    );
  }
  list.push({ id: 'context-ram', label: tx('Context in RAM'), hint: tx('The whole model on the graphics card, its memory of the conversation in system RAM. For long context on a model that only just fits.') });
  return list;
}

const VERDICTS: Record<PlacementPlan['verdict'], { label: string; color: string }> = {
  fits: { label: msg('Fits'), color: 'var(--success)' },
  tight: { label: msg('Fits, just'), color: 'var(--warning)' },
  disk: { label: msg('Reads from SSD'), color: 'var(--warning)' },
  'wont-load': { label: msg('Won’t fit'), color: 'var(--danger)' },
  unknown: { label: msg('Unknown'), color: 'var(--ink-faint)' },
};

function VerdictChip({ plan }: { plan: PlacementPlan }) {
  const v = VERDICTS[plan.verdict];
  return (
    <span
      className="whitespace-nowrap rounded-full px-3 py-0.5 text-xs"
      style={{ color: v.color, border: `1px solid color-mix(in srgb, ${v.color} 45%, transparent)` }}
      data-verdict={plan.verdict}
    >
      {tx(v.label)}
    </span>
  );
}

function RecommendedTag() {
  return <span className="ml-2 text-2xs font-normal" style={{ color: 'var(--accent)' }}>{tx('Recommended')}</span>;
}

function Section({ title, hint, control, recommended }: { title: string; hint: string; control?: React.ReactNode; recommended?: boolean }) {
  return (
    <div className="mt-4">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium">
          {title} {recommended && <RecommendedTag />}
        </span>
        {control}
      </div>
      <p className="mt-1 text-xs text-ink-faint">{hint}</p>
    </div>
  );
}

function Fold({ label, open, onToggle, id }: { label: string; open: boolean; onToggle: () => void; id: string }) {
  return (
    <button className="flex min-h-[40px] w-full items-center justify-between px-3 text-xs font-medium" onClick={onToggle} aria-expanded={open} data-fold={id}>
      {label}
      <span className="font-mono text-ink-faint">{open ? '−' : '+'}</span>
    </button>
  );
}

function Slider({
  id,
  label,
  value,
  max,
  readout,
  ends,
  hint,
  onChange,
  recommended,
}: {
  id: string;
  label: string;
  value: number;
  max: number;
  readout: string;
  ends: string[];
  hint: string;
  onChange: (i: number) => void;
  recommended?: boolean;
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-xs font-medium">
          {label} {recommended && <RecommendedTag />}
        </label>
        <span className="font-mono text-xs">{readout}</span>
      </div>
      <input id={id} type="range" className="mt-1 w-full" min={0} max={max} step={1} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <div className="flex justify-between text-2xs text-ink-faint">
        {ends.map((e, i) => (
          <span key={i}>{e}</span>
        ))}
      </div>
      <p className="mt-1 text-xs text-ink-faint">{hint}</p>
    </div>
  );
}

/** The small horizontal tab strip: one pick out of a few, accent on the live one. */
function SegTabs<T extends string>({
  options,
  value,
  onChange,
  label,
  data,
}: {
  options: Array<{ id: T; label: string; disabled?: boolean; title?: string }>;
  value: T | null;
  onChange: (v: T) => void;
  label: string;
  data?: string;
}) {
  return (
    <div className="flex rounded-full border p-0.5 text-xs" style={{ borderColor: 'var(--line)' }} role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.id}
          className="min-h-[32px] rounded-full px-4 disabled:opacity-40"
          disabled={o.disabled}
          title={o.title}
          aria-pressed={value === o.id}
          style={value === o.id ? { background: 'var(--accent)', color: 'var(--on-accent)' } : { color: 'var(--ink-faint)' }}
          onClick={() => onChange(o.id)}
          {...(data ? { [`data-${data}`]: o.id } : {})}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Every remaining flag, grouped, each with a sentence and the flag it sets. */
export function ExpertControls({
  model,
  params,
  runOn,
  unified,
  onChange,
  onChangePlacement,
}: {
  model: LocalModel;
  params: LoadParams;
  runOn: RunOn;
  unified: boolean;
  onChange: (p: Partial<LoadParams>) => void;
  onChangePlacement: (p: Partial<LoadParams>) => void;
}) {
  useTexts();
  const layers = model.layers;
  const moe = isMoe(model);
  const mlxDflash2 = model.format === 'mlx' && isStockDflash2Target(model);
  return (
    <div className="space-y-4 border-t px-3 pb-3 pt-3" style={{ borderColor: 'var(--line)' }}>
      <Group title={tx('Where it runs')}>
        {!unified && model.format !== 'mlx' && (
          <Row label={tx('CPU only')} flag="--n-gpu-layers 0" hint={tx('Ignore the graphics card and run everything on the processor. Slow, but it always works.')}>
            <Toggle value={runOn === 'cpu'} onChange={(v) => onChangePlacement({ gpuLayers: v ? 0 : layers, cpuMoeLayers: undefined, cpuFfnLayers: undefined })} label={tx('CPU only')} />
          </Row>
        )}
        {runOn === 'hybrid' && (
          <>
            <Row label={tx('Layers on the graphics card')} flag="--n-gpu-layers" hint={tx('The same setting as the Custom slider. llama.cpp puts the last layers on the GPU.')}>
              <NumberInput value={params.gpuLayers} min={0} max={layers ?? 999} placeholder="all" onChange={(n) => onChangePlacement({ gpuLayers: n })} />
            </Row>
            {moe ? (
              <>
                <Row label={tx('Expert layers in RAM')} flag="--n-cpu-moe N  (all: --cpu-moe)" hint={tx('How many layers keep their experts in system memory instead of on the graphics card. The model uses only a few experts per word, so this costs less speed than it sounds.')}>
                  <NumberInput value={params.cpuMoeLayers} min={0} max={layers ?? 999} placeholder="0" onChange={(n) => onChangePlacement({ cpuMoeLayers: n })} />
                </Row>
                <Row label={tx('Expert cache on the graphics card (MB)')} flag="--moe-cache-mib" hint={tx('Keeps the experts this model reaches for most often in spare graphics memory. Speeds up replies when experts live in RAM. Needs a recent engine build.')}>
                  <NumberInput value={params.moeCacheMiB} min={0} max={65536} placeholder="off" onChange={(n) => onChange({ moeCacheMiB: n })} />
                </Row>
              </>
            ) : (
              <Row label={tx('Feed-forward layers in RAM')} flag="--n-cpu-ffn N" hint={tx('How many layers run their feed-forward part (the bulkiest piece) from system memory, keeping attention on the graphics card.')}>
                <NumberInput value={params.cpuFfnLayers} min={0} max={layers ?? 999} placeholder="0" onChange={(n) => onChangePlacement({ cpuFfnLayers: n })} />
              </Row>
            )}
          </>
        )}
        {!unified && runOn !== 'cpu' && (
          <Row label={tx('Context on the graphics card')} flag="--no-kv-offload when off" hint={tx('Off moves the conversation memory into system RAM. Frees graphics memory for the model, at some speed cost.')}>
            <Toggle value={params.kvOnGpu !== false} onChange={(v) => onChangePlacement({ kvOnGpu: v ? undefined : false, gpuLayers: params.gpuLayers ?? layers })} label={tx('Context on the graphics card')} />
          </Row>
        )}
        {hasTables(model) && (
          <Row label={tx('Lookup table on disk')} flag="--lazy-mode on" hint={tx('This model ships a large table it reads only a few KB of per word. Leave it on your SSD instead of filling memory. Needs Read the file as needed.')}>
            <Toggle value={params.lazyTables !== false} onChange={(v) => onChange({ lazyTables: v })} disabled={params.mmap === false} label={tx('Lookup table on disk')} />
          </Row>
        )}
        <p className="text-2xs text-ink-faint">
          {tx('We work out where everything goes before loading and pass it to llama.cpp as is ({flag}), so the meter above is what you get.')
            .split('{flag}').flatMap((part, i) => (i ? [<span key="flag" className="font-mono">--fit off</span>, part] : [part]))}
        </p>
      </Group>

      {model.format !== 'mlx' && (
        <Group title={tx('Reasoning')}>
          <Row label={tx('Thinking')} flag="chat_template_kwargs.enable_thinking" hint={tx('On by default. Lets reasoning-capable local models think before answering. Applies to this model, not individual chats; models without reasoning may ignore it.')}>
            <Toggle value={params.thinking !== false} onChange={(v) => onChange({ thinking: v })} label={tx('Thinking')} />
          </Row>
        </Group>
      )}

      <Group title={tx('Speed')}>
        <Row label={tx('Flash attention')} flag="--flash-attn" hint={tx('A faster, leaner way to do the attention math. The smaller memory precisions need it. Auto turns it on where this engine supports it.')}>
          <select
            className="input w-24 py-1 text-xs"
            value={params.flashAttention === undefined ? 'auto' : params.flashAttention ? 'on' : 'off'}
            onChange={(e) => onChange({ flashAttention: e.target.value === 'auto' ? undefined : e.target.value === 'on' })}
          >
            <option value="auto">{tx('Auto')}</option>
            <option value="on">{tx('On')}</option>
            <option value="off">{tx('Off')}</option>
          </select>
        </Row>
        <Row label={tx('Processor threads')} flag="--threads" hint={tx('How many processor cores work on the parts that run on the CPU. Empty lets the engine choose.')}>
          <NumberInput value={params.threads} min={1} max={256} placeholder={tx('auto')} onChange={(n) => onChange({ threads: n })} />
        </Row>
        <Row label={tx('Threads for reading prompts')} flag="--threads-batch" hint={tx('Cores used while the model reads a long message or file, separate from writing the reply.')}>
          <NumberInput value={params.threadsBatch} min={1} max={256} placeholder={tx('auto')} onChange={(n) => onChange({ threadsBatch: n })} />
        </Row>
        <Row label={tx('Batch size')} flag="--batch-size" hint={tx('How much of your prompt it reads in one go. Bigger reads long files faster and uses more memory.')}>
          <NumberInput value={params.batchSize} min={16} max={8192} placeholder={tx('auto')} onChange={(n) => onChange({ batchSize: n })} />
        </Row>
        <Row label={tx('Micro-batch')} flag="--ubatch-size" hint={tx('The chunk the graphics card actually works on. Lower it if loading fails with an out-of-memory error.')}>
          <NumberInput value={params.ubatchSize} min={16} max={4096} placeholder={tx('auto')} onChange={(n) => onChange({ ubatchSize: n })} />
        </Row>
      </Group>

      <Group title={tx('Guessing ahead')}>
        <Row
          label={tx('Speculative decoding')}
          flag={mlxDflash2 ? undefined : '--spec-default'}
          hint={mlxDflash2
            ? tx('Lets the selected draft guess ahead for the main model to check.')
            : tx('Guesses the next few words from text already in the chat and checks them in one step. Edits that repeat existing code come out several times faster.')}
        >
          <Toggle value={params.speculative !== false} onChange={(on) => onChange({ speculative: on ? undefined : false })} label={tx('Speculative decoding')} />
        </Row>
        {!isStockDflash2Target(model) && params.speculative !== false && <DraftModelRow model={model} value={params.draftModelId} onChange={(id) => onChange({ draftModelId: id })} />}
      </Group>

      <Group title={tx('Memory and loading')}>
        <Row label={tx('Read the file as needed')} flag="--load-mode mmap / none" hint={tx('Maps the model file instead of copying it in. Starts faster and lets a model bigger than RAM run from your SSD. Off reads it all in first.')}>
          <Toggle value={params.mmap !== false} onChange={(v) => onChange({ mmap: v })} label={tx('Read the file as needed')} />
        </Row>
        <Row label={tx('Pin in memory')} flag="--load-mode mmap+mlock" hint={tx("Stops the computer swapping the model out. Uses a full copy's worth of system memory.")}>
          <Toggle value={params.mlock ?? false} onChange={(v) => onChange({ mlock: v, ...(v ? { ttlSeconds: 0 } : {}) })} label={tx('Pin in memory')} />
        </Row>
        <Row label={tx('Unload when idle (seconds)')} flag="ttl" hint={tx("Seconds without a request before the model is let go. 0 keeps it loaded; empty uses the server's limit.")}>
          <NumberInput value={params.ttlSeconds} min={0} max={86_400} placeholder={tx('server default')} onChange={(n) => onChange({ ttlSeconds: n })} />
        </Row>
      </Group>

      <Group title={tx('Long context and repeatability')}>
        <Row label={tx('RoPE frequency base')} flag="--rope-freq-base" hint={tx('Stretches a model past the context it was trained for. Leave it empty unless the model card says to set it.')}>
          <NumberInput value={params.ropeFreqBase} min={0} max={10_000_000} placeholder={tx('model default')} onChange={(n) => onChange({ ropeFreqBase: n })} />
        </Row>
        <Row label={tx('RoPE frequency scale')} flag="--rope-freq-scale" hint={tx('The simpler stretch: 0.5 doubles usable context, at a quality cost.')}>
          <NumberInput value={params.ropeFreqScale} min={0} max={8} step={0.05} placeholder={tx('model default')} onChange={(n) => onChange({ ropeFreqScale: n })} />
        </Row>
        <Row label={tx('Seed')} flag="--seed" hint={tx('Fix it to get the same answer to the same question every time. Empty means random.')}>
          <NumberInput value={params.seed} min={0} max={2 ** 31 - 1} placeholder={tx('random')} onChange={(n) => onChange({ seed: n })} />
        </Row>
      </Group>

      {model.architecture && (
        <p className="text-2xs text-ink-faint">
          {model.architecture} · {tx('{n} layers', { n: layers ?? '?' })} · {tx('{n} KV heads', { n: model.kvHeads ?? '?' })}
          {moe && model.weightLayout ? ` · ${tx('experts {n}% of the file', { n: Math.round(model.weightLayout.expertShare * 100) })}` : ''}
          {model.sizeBytes ? ` · ${tx('{size} on disk', { size: formatBytes(model.sizeBytes) })}` : ''}
        </p>
      )}
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3">
      <p className="border-t pt-2 text-xs font-medium text-ink-soft" style={{ borderColor: 'var(--line)' }}>
        {title}
      </p>
      {children}
    </div>
  );
}

function Row({ label, hint, flag, wrap, children }: { label: string; hint: string; flag?: string; wrap?: boolean; children: React.ReactNode }) {
  return (
    <div>
      <div className={`flex items-center justify-between gap-x-3 ${wrap ? 'flex-wrap gap-y-1' : ''}`}>
        <label className="text-xs">{label}</label>
        {children}
      </div>
      <p className="mt-0.5 text-2xs text-ink-faint">{hint}</p>
      {flag && <p className="mt-0.5 font-mono text-2xs text-ink-faint">{flag}</p>}
    </div>
  );
}

/** A number field whose empty state means "unset", not zero. */
function NumberInput({
  value,
  min,
  max,
  step,
  placeholder,
  onChange,
}: {
  value?: number;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  onChange: (n: number | undefined) => void;
}) {
  return (
    <input
      type="number"
      className="input w-24 py-1 text-xs"
      min={min}
      max={max}
      step={step}
      placeholder={placeholder}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
    />
  );
}

/**
 * An explicit local selection; listing the models never chooses or fetches one.
 * With `byDefault` (a stock target on an NVIDIA engine) the engine attaches the
 * DFlash2 head when none is named, so the row shows it chosen, and None is
 * saved as an empty id, which keeps it off.
 */
export function DraftModelRow({ model, value, byDefault = false, onChange }: { model: LocalModel; value?: string; byDefault?: boolean; onChange: (id: string | undefined) => void }) {
  useTexts();
  const [models, setModels] = useState<LocalModel[] | null>(null);
  useEffect(() => {
    let live = true;
    window.nekko
      .engineModels()
      .then((all) => {
        if (!live || !all) return;
        setModels(all);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [model.id]);
  const candidates = draftModelCandidates(model, models ?? []);
  if (candidates.length === 0 && !value) return null;
  const heads = candidates.filter(dflash2DraftName);
  const mlx = model.format === 'mlx';
  const automatic = byDefault && value === undefined && heads.length > 0;
  const shown = automatic ? heads[0].id : value || undefined;
  return (
    <Row
      label={tx('Draft model')}
      wrap={heads.length > 0}
      flag={mlx ? '--draft-model' : '--spec-draft-model'}
      hint={heads.length
        ? mlx
          ? tx('DFlash2 is experimental, slower in tests, and can change greedy output. Needs mlx-vlm 0.8.1. None uses usual MLX.')
          : byDefault
          ? tx('On by default with an NVIDIA graphics card: about a third faster on long code in our tests. None turns it off.')
          : tx('Stock Qwen3.8-27B only. Use Full (f16) cache, which matched greedy output in tests.')
        : tx('A small model from the same family that guesses ahead. Optional; the guessing above needs none.')}
    >
      <select
        aria-label={tx('Draft model')}
        className={`input ${heads.length ? 'w-60 max-w-full' : 'w-40'} py-1 text-xs`}
        value={shown ?? ''}
        onChange={(e) => onChange(e.target.value || (byDefault ? '' : undefined))}
      >
        <option value="">{tx('None')}</option>
        {shown && !candidates.some((m) => m.id === shown) && (
          <option value={shown} disabled>{models ? tx('Saved draft unavailable') : tx('Saved draft')}</option>
        )}
        {candidates.map((m) => {
          const name = dflash2DraftName(m);
          return (
            <option key={m.id} value={m.id} title={name ? m.id : undefined}>
              {name ? (heads.length === 1 ? name : `${name} · ${m.id}`) : m.id}
            </option>
          );
        })}
      </select>
    </Row>
  );
}

function nearest(stops: number[], value: number): number {
  return stops.reduce((best, s) => (Math.abs(s - value) < Math.abs(best - value) ? s : best), stops[0]);
}

function AirllmNote() {
  return <p className="mt-1 text-xs text-ink-faint" data-airllm-note>
    {tx('Reads the whole model from disk for every token, so replies take seconds to minutes per token. The first load splits the model into layers once; it needs about the model’s size in free disk.')}
  </p>;
}
