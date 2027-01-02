import { useEffect, useMemo, useRef, useState } from 'react';
import type { EngineLoadPreset, GpuFit, LoadParams, LocalModel, Recommendation, SplitPreset } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { useLoadPlacement } from './LoadMemoryMeter.js';
import {
  contextPerSession,
  differsFromLoaded,
  expertCacheMiB,
  fromPreset,
  fromRecommendation,
  hasTables,
  matchesRecommendation,
  runOnOf,
  sessionsOf,
  toPlacementRequest,
  type RunOn,
} from './loadSettings.js';
import { tx } from '../../texts.js';

// Library presets share an index file; finish earlier writes before later edits.
let presetWrites = Promise.resolve();

/**
 * One model's load settings as something to edit: the parameters it loads
 * with, what the planner says they take, the recommendation, and a write for
 * every change. The load drawer and the model picker's details are two
 * layouts over this one state.
 */
export function useLoadSettings({ providerId, model, loadedParams, savePreset, onDone }: {
  providerId: string;
  model: LocalModel & { loaded: boolean; gpuFit?: GpuFit };
  /** What the running copy was loaded with, when the engine says. */
  loadedParams?: LoadParams;
  savePreset?: (id: string, patch: EngineLoadPreset) => Promise<void>;
  onDone: () => void;
}) {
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
  const layers = model.layers;
  const mlx = model.format === 'mlx';
  // AirLLM streams layers from disk: none of llama.cpp's placement or memory controls apply.
  const air = model.format === 'safetensors';
  // A Basalt pack carries its weights, tokenizer and drafter, and Basalt sets its own placement.
  const basalt = model.format === 'basalt';

  const edits = useRef(0);
  const [saveFailed, setSaveFailed] = useState(false);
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
      if (edits.current === revision) onDone();
    }, () => {
      if (edits.current === revision) {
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

  const perSession = contextPerSession(params);
  const sessions = sessionsOf(params);
  const setContext = (perSessionTokens: number) => {
    patch({ contextTokens: perSessionTokens * sessions }, split === 'coding' ? 'custom' : split);
  };
  const setSessions = (n: number) => patch({ contextTokens: perSession * n, parallelSlots: n > 1 ? n : undefined });
  return {
    params, split, plan, hardware, pending, previous, rec, applied, saveFailed, runOn, unified, noGpu, matches, stale,
    perSession, sessions, configure, patch, patchCustom, applyRecommendation, setRunOn, pickPreset, setContext, setSessions,
  };
}
