import React, { useEffect, useState } from 'react';
import type { LoadParams, LocalModel, SplitPreset } from '@nekko-agent/shared';
import { engineDraftsByDefault, fusionStrength, type ModelInfo } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { CheckIcon } from '../../icons.js';
import { tx, useTexts } from '../../texts.js';
import { Shown } from '../ModeViews.js';
import { QuietTabs } from '../primitives/Quiet.js';
import { Toggle } from '../primitives/index.js';
import { formatBytes, formatTokens } from '../runtimes/verdict.js';
import { FoldSub } from '../engine/FoldSub.js';
import { ExpertControls, splitPresets } from '../engine/EngineLoadDrawer.js';
import { SupportedEngines } from '../engine/SupportedEngines.js';
import { draftLabel, engineOf } from '../engine/ModelSetup.js';
import { dflash2DraftName, draftModelCandidates, isStockDflash2Target, namedDraftsNotRunnable } from '../engine/draftModels.js';
import { KEEP_LABELS, PRECISIONS, SESSION_STOPS, hasTables, isMoe, keepOf, keepParams, precisionOf } from '../engine/loadSettings.js';
import { breakdown, sumRam, sumVram } from '../engine/memoryBreakdown.js';
import { useLoadSettings } from '../engine/useLoadSettings.js';
import { useModelRowActions } from '../engine/ModelRowActions.js';
import { ENGINE_PROVIDER_ID } from '../engine/localModelShortcuts.js';
import { useEngineLibrary } from './useEngineLibrary.js';
import { ContextSlider, Explained, Fact, MemoryUse, type OwnMemory } from './ModelDetailsParts.js';
import type { LoadState, PickerServer } from './usePickerServers.js';

type Library = NonNullable<ReturnType<typeof useEngineLibrary>['library']>;

/** The folder a file is in, for either kind of path. */
const folderOf = (path: string) => path.replace(/[\\/][^\\/]*$/, '') || path;

/**
 * The details of a model on this computer: what it takes, its context and its
 * facts first, then the controls most people never touch, folded, each saying
 * its value. Every change saves to the model, as on the Models page.
 */
export function LocalModelPanel({ id, state, progress, server, others, onLoad, onUnload, onUnloadOther, onChanged, onSaved, onGone, use }: {
  id: string;
  state: LoadState;
  progress?: number;
  server?: PickerServer;
  /** Other models in memory here, which could make room. */
  others: { id: string; name: string; bytes: number }[];
  onLoad: (params?: LoadParams) => Promise<unknown>;
  onUnload: () => void;
  onUnloadOther: (id: string) => Promise<unknown>;
  /** The picker's own list may have changed. */
  onChanged: () => void;
  onSaved: (ok: boolean) => void;
  /** Deleted: there is nothing left to show. */
  onGone: () => void;
  /** "Use in this chat", drawn first in the row of actions. */
  use: React.ReactNode;
}) {
  useTexts();
  const { library, failed, refresh, savePreset } = useEngineLibrary();
  // Loaded from elsewhere, or by this panel: what it runs with is worth reading again.
  useEffect(() => { if (state === 'loaded' || state === 'idle') void refresh(); }, [state, refresh]);
  const model = library?.models.find((m) => m.id === id);
  if (failed || (library && !model)) return <div role="alert" className="flex flex-wrap items-center gap-2 py-2 text-xs">{use}{tx("Couldn't read this model's settings.")}<button type="button" className="btn btn-ghost" onClick={() => void refresh()}>{tx('Retry')}</button></div>;
  if (!library || !model) return <div className="py-2 text-xs text-ink-faint">{use}<p role="status" className="pt-2">{tx('Loading…')}</p></div>;
  const save = async (modelId: string, patch: Parameters<typeof savePreset>[1], fromPanel = false) => {
    try { await savePreset(modelId, patch, fromPanel); onSaved(true); } catch (e) { onSaved(false); throw e; }
  };
  return <Loaded key={id} {...{ model, library, state, progress, server, others, onLoad, onUnload, onUnloadOther, use, onGone, save }} updated={() => { onChanged(); void refresh(); }} />;
}

function Loaded({ model, library, state, progress, server, others, onLoad, onUnload, onUnloadOther, updated, save, onGone, use }: {
  model: LocalModel & { loaded: boolean }; library: Library; state: LoadState; progress?: number; server?: PickerServer;
  others: { id: string; name: string; bytes: number }[];
  onLoad: (params?: LoadParams) => Promise<unknown>; onUnload: () => void; onUnloadOther: (id: string) => Promise<unknown>;
  updated: () => void; save: (id: string, patch: NonNullable<LocalModel['preset']>, fromPanel?: boolean) => Promise<void>;
  onGone: () => void; use: React.ReactNode;
}) {
  const { models, status } = library;
  const engines = status.engines ?? [];
  const resident = server?.resident.get(model.id) ?? status.resident.find((r) => r.id === model.id);
  const loaded = state === 'loaded';
  const s = useLoadSettings({ providerId: ENGINE_PROVIDER_ID, model: { ...model, loaded }, loadedParams: status.resident.find((r) => r.id === model.id)?.params, savePreset: (id, patch) => save(id, patch, true), onDone: updated });
  const { params, plan, previous, rec, split, runOn, unified, noGpu, patch } = s;
  const actions = useModelRowActions(ENGINE_PROVIDER_ID, updated);
  const [undo, setUndo] = useState<{ params: LoadParams; split: SplitPreset } | null>(null);
  const [speed, setSpeed] = useState<number>();
  const planned = model.format === undefined || model.format === 'gguf';
  const tuned = model.format !== 'basalt';
  const air = model.format === 'safetensors';
  const pushToast = useStore((st) => st.pushToast);

  useEffect(() => {
    let live = true;
    setSpeed(undefined);
    if (planned) void window.nekko.machineSpeedEstimates?.({ repo: model.sourceRepo ?? '', name: model.name, builds: [{ file: model.path, quant: model.quantization ?? '', sizeBytes: model.sizeBytes }] })
      .then((r) => { if (live) setSpeed(r?.estimates[model.path]?.tokensPerSecond); }).catch(() => undefined);
    return () => { live = false; };
  }, [planned, model.sourceRepo, model.name, model.path, model.quantization, model.sizeBytes]);

  // While the planner works on an edit, the figure before it stays rather than blinking away.
  const shownPlan = plan ?? previous?.plan ?? null;
  const parts = shownPlan && shownPlan.verdict !== 'unknown' ? breakdown(shownPlan, plan ? params : previous!.params, model.layers) : null;
  const pools = server?.pools ?? [];
  const shared = pools.some((p) => p.shared) || unified;
  const estimate: OwnMemory | null = parts ? { vram: sumVram(parts), ram: shared ? sumVram(parts) : sumRam(parts) } : null;
  const own: OwnMemory | null = loaded && resident?.vramBytes
    ? { vram: resident.vramBytes, ram: shared ? resident.vramBytes : estimate?.ram }
    : estimate;
  const total = own ? (own.vram ?? 0) + (shared ? 0 : own.ram ?? 0) : null;

  const busy = state === 'loading' || state === 'unloading';
  const blocked = plan?.verdict === 'wont-load' && !loaded;
  // Worth offering only when it would free as much as is missing.
  const swap = blocked && plan.reason !== 'context-over-max' ? others.find((o) => o.bytes >= (plan.shortByBytes ?? Infinity)) : undefined;
  const load = () => { if (!busy) void onLoad(tuned && planned ? params : undefined); };
  const asRecommended = !!rec && Object.values(s.matches).every(Boolean);

  const drafts = draftModelCandidates(model, models);
  const brokenDrafts = namedDraftsNotRunnable(model, models);
  const heads = drafts.filter(dflash2DraftName);
  const byDefault = isStockDflash2Target(model) && params.speculative !== false && model.format !== 'mlx' && engineDraftsByDefault();
  const draft = byDefault && params.draftModelId === undefined && heads.length ? heads[0]!.id : params.speculative === false ? '' : params.draftModelId ?? '';
  const draftName = draft ? drafts.find((m) => m.id === draft) : undefined;
  const engine = engineOf(model, engines);
  const strength = fusionStrength({ id: model.id, name: model.name, providerId: ENGINE_PROVIDER_ID } as ModelInfo);

  const verdict = !plan || loaded ? null
    : plan.verdict === 'wont-load' ? { tone: 'text-danger-text', text: plan.reason === 'context-over-max' ? tx('That is more context than this model supports.') : plan.shortByBytes ? tx('{pool} is short by {size}.', { pool: plan.reason === 'ram' ? 'RAM' : 'VRAM', size: formatBytes(plan.shortByBytes) }) : tx('It does not fit in memory.') }
    : plan.verdict === 'disk' ? { tone: 'text-warning-text', text: tx('Runs, reading part of the model from your SSD. Replies will be slower.') }
    : plan.verdict === 'tight' ? { tone: 'text-warning-text', text: tx('Fits, with little room left.') }
    : plan.verdict === 'fits' ? { tone: 'text-success-text', text: tx('Fits in memory.') } : null;

  return <div data-local-panel={model.id}>
    <div className="flex flex-wrap items-center gap-2">
      {use}
      {/* One button through every state, so focus stays on it. */}
      <button type="button" className="btn" data-panel-load aria-disabled={busy || (blocked && !loaded) || undefined}
        title={blocked ? verdict?.text : undefined} onClick={() => { if (busy || blocked) return; if (loaded) onUnload(); else load(); }}>
        {state === 'loading' ? (progress !== undefined ? tx('Loading {n}%', { n: Math.round(progress * 100) }) : tx('Loading…')) : state === 'unloading' ? tx('Unloading…') : loaded ? tx('Unload') : tx('Load now')}
      </button>
      {loaded && s.stale && <button type="button" className="btn btn-ghost text-accent" onClick={load} data-panel-reload>{tx('Reload with these settings')}</button>}
    </div>
    {loaded && s.stale && <p className="pt-1 text-2xs text-ink-faint">{tx('It still runs with its earlier settings.')}</p>}

    {rec && <div className="pt-2" data-panel-recommended={asRecommended ? 'on' : 'off'}>
      {asRecommended ? <div className="flex items-start gap-2 text-xs text-ink-soft">
        <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden="true" />
        <details className="min-w-0 flex-1"><summary className="cursor-pointer">{tx('Recommended settings')}</summary>
          <ul className="space-y-1 pt-1 text-2xs leading-relaxed text-ink-faint">{rec.why.map((w) => <li key={w.field}><span className="text-ink-soft">{w.field}: {w.value}.</span> {w.sentence}</li>)}</ul></details>
        {undo && <button type="button" className="btn btn-ghost px-2! text-xs" onClick={() => { s.configure(undo.params, undo.split); setUndo(null); }}>{tx('Undo')}</button>}
      </div> : <button type="button" className="btn text-xs" onClick={() => { setUndo({ params, split }); s.applyRecommendation(rec); }}>{tx('Use recommended settings')}</button>}
    </div>}

    <div className="pt-4">
      <Explained strong label={loaded ? tx('Memory in use') : tx('Memory if loaded')} info={shared
        ? tx('This computer’s GPU and processor share one memory, so VRAM here is the part of the RAM the GPU holds. What a model takes counts in both.')
        : tx('VRAM is the graphics card’s own memory, where a model runs fastest. RAM is the computer’s. A model can fit in one and crowd the other.')} />
      {pools.length > 0 ? <MemoryUse pools={pools} own={own} loaded={loaded} updating={s.pending} /> : <p className="text-xs text-ink-faint">{tx('This computer has not reported its memory yet.')}</p>}
      {verdict && <div className="flex min-h-7 flex-wrap items-center justify-between gap-2 pt-1 text-xs">
        <p className={verdict.tone} role="status" data-panel-verdict={plan!.verdict}>{verdict.text}</p>
        {swap && <button type="button" className="btn btn-ghost px-2! text-xs" onClick={() => void onUnloadOther(swap.id).then((ok) => { if (ok) void onLoad(params); })}>{tx('Unload {name} and load', { name: swap.name })}</button>}
      </div>}
      {!planned && !loaded && <p className="pt-1 text-2xs text-ink-faint">{tx('The file is {size}. What it takes with its context is not known before it loads.', { size: formatBytes(model.sizeBytes) })}</p>}
      <dl className="grid grid-cols-2 gap-4 pt-2">
        <div><dd className="text-sm font-semibold tabular-nums text-ink" title={tx('An estimate from this computer’s memory speed, not a measurement')} data-panel-speed>{speed && speed > 0 ? `~${Number(speed.toPrecision(2))} tok/s` : tx('Unknown')}</dd><dt className="text-2xs text-ink-faint">{tx('Estimated speed')}</dt></div>
        <div><dd className="text-sm font-semibold tabular-nums text-ink">{total ? formatBytes(total) : formatBytes(model.sizeBytes)}</dd><dt className="text-2xs text-ink-faint">{total ? tx('This model') : tx('File size')}</dt></div>
      </dl>
    </div>

    {tuned && <div className="pt-4">
      <ContextSlider value={s.perSession} max={model.maxContext ?? 131072} recommended={rec?.request.contextTokens} onChange={s.setContext}
        info={tx('How much the model can keep in mind at once: the chat, files and pictures. More takes more memory. A book is roughly 100K tokens, a prompt of a paragraph or two 100 to 300.')} />
      {s.sessions > 1 && <p className="pt-1 text-2xs text-ink-faint">{tx('For each of {n} chats at once, {total} in all.', { n: s.sessions, total: formatTokens(s.perSession * s.sessions) })}</p>}
    </div>}

    <div className="pt-4">
      <p className="pb-1 text-xs font-semibold text-ink-soft">{tx('About')}</p>
      <dl>
        {model.parameterSize && <Fact label={tx('Parameters')}>{model.parameterSize}</Fact>}
        {model.maxContext && <Fact label={tx('Longest context')}>{formatTokens(model.maxContext)}</Fact>}
        {strength.tier && <Fact label={tx('Strength')} title={tx('How Automatic ranks it')}>{`${strength.tier[0]!.toUpperCase()}${strength.tier.slice(1)}, ${strength.canLead ? tx('can lead a chat') : strength.canSubagent ? tx('subagents only') : tx('too small for agent work')}`}</Fact>}
        <Fact label={tx('File')}>{[(model.format ?? 'gguf').toUpperCase(), model.quantization, formatBytes(model.sizeBytes)].filter(Boolean).join(' · ')}</Fact>
      </dl>
      <div className="flex min-w-0 items-center gap-2">
        <p className="min-w-0 flex-1 select-text truncate text-left font-mono text-2xs text-ink-faint" dir="rtl" title={model.path} data-panel-path><bdi dir="ltr">{model.path}</bdi></p>
        <button type="button" className="btn btn-ghost shrink-0 px-2! text-xs" onClick={() => void navigator.clipboard.writeText(model.path).then(() => pushToast('success', tx('Path copied.')), () => pushToast('error', tx('Could not copy.')))}>{tx('Copy')}</button>
        <button type="button" className="btn btn-ghost shrink-0 px-2! text-xs" onClick={() => void window.nekko.openPath(folderOf(model.path)).catch((e: unknown) => pushToast('error', String(e)))}>{tx('Open folder')}</button>
      </div>
    </div>

    <div className="pt-4 [&>details]:mt-0!" data-panel-controls>
      <p className="pb-1 text-xs font-semibold text-ink-soft">{tx('Controls')}</p>
      {model.modality !== 'image' && <SupportedEngines title={tx('Engine')} showTransfer model={model} engines={engines} selected={engine?.id} saving={false}
        onSelect={(next) => void save(model.id, { engine: next }).then(updated, () => undefined)} onChanged={updated} />}

      {tuned && !air && <FoldSub title={tx('Draft model')} meta={draft ? (draftName ? draftLabel(draftName, drafts) : tx('Saved draft unavailable')) : tx('None')} data-panel-draft>
        <p className="pb-2 text-xs text-ink-soft">{tx('A small helper that guesses the next words for this model to check, which can make replies faster. It takes some memory of its own.')}</p>
        <div role="radiogroup" aria-label={tx('Draft model')}>
          {[{ id: '', name: tx('None'), note: '' }, ...drafts.map((m) => ({ id: m.id, name: draftLabel(m, drafts), note: [
            formatBytes(m.sizeBytes),
            dflash2DraftName(m) ? (model.format === 'mlx' ? tx('experimental: slower in our tests, and can change answers') : tx('about a third faster on long code in our tests; keep memory precision on Full for the same answers'))
              : tx('the model checks every guess, so answers should not change; speed not measured here'),
          ].join(' · ') }))].map((o) => <button key={o.id || 'none'} type="button" role="radio" aria-checked={draft === o.id} className="quiet-row"
            onClick={() => { const next = o.id || (byDefault ? '' : undefined); patch({ draftModelId: next, ...(next ? { speculative: undefined } : {}) }); }}>
            <span className="min-w-0 flex-1"><span className={`block text-xs font-medium ${draft === o.id ? 'text-accent' : ''}`}>{o.name}</span>{o.note && <span className="block text-2xs text-ink-faint">{o.note}</span>}</span>
            {draft === o.id && <CheckIcon className="size-3.5 shrink-0 text-accent" aria-hidden="true" />}
          </button>)}
        </div>
        {brokenDrafts.map((m) => <p key={m.id} className="px-3 py-1 text-2xs text-ink-faint">{tx('{name} (this pairing cannot load yet)', { name: m.name })}</p>)}
        {!drafts.length && <p className="px-3 text-2xs text-ink-faint">{tx('No draft for this model on this computer.')}</p>}
      </FoldSub>}

      {tuned && !air && <FoldSub title={tx('Memory')} meta={[planned && !unified ? (runOn === 'gpu' ? 'GPU' : runOn === 'hybrid' ? tx('Hybrid') : 'CPU') : null, tx(PRECISIONS[precisionOf(params)]!.label), tx(KEEP_LABELS[keepOf(params)]!)].filter(Boolean).join(' · ')} data-panel-memory>
        {planned && !unified && <Explained label={tx('Run on')} info={tx('GPU only is fastest when the model fits. Hybrid shares it between the graphics card and RAM, so bigger models fit.')}
          trailing={<QuietTabs role="radiogroup" label={tx('Run on')} value={runOn === 'cpu' ? null : runOn} onChange={s.setRunOn} items={[{ value: 'gpu', label: tx('GPU only'), disabled: noGpu }, { value: 'hybrid', label: tx('Hybrid'), disabled: noGpu }]} />} />}
        {planned && !unified && runOn === 'hybrid' && <div role="radiogroup" aria-label={tx('How to split it')} className="pb-2">
          {splitPresets(isMoe(model), hasTables(model)).map((o) => <button key={o.id} type="button" role="radio" aria-checked={split === o.id} className="quiet-row" onClick={() => void s.pickPreset(o.id)}>
            <span className="min-w-0 flex-1"><span className={`block text-xs font-medium ${split === o.id ? 'text-accent' : ''}`}>{o.label}</span><span className="block text-2xs text-ink-faint">{o.hint}</span></span>
            {split === o.id && <CheckIcon className="size-3.5 shrink-0 text-accent" aria-hidden="true" />}
          </button>)}
        </div>}
        <Explained label={tx('Precision')} info={tx('How exactly the model stores what it has read. Standard takes half the memory of Full and gave the same answers in our tests. Compact fits the most, but long replies can drift.')}
          trailing={<QuietTabs role="radiogroup" label={tx('Precision')} value={String(precisionOf(params))} onChange={(i) => patch({ kvCacheDtype: PRECISIONS[Number(i)]!.dtype })} items={PRECISIONS.map((p, i) => ({ value: String(i), label: tx(p.label) }))} />} />
        <Explained label={tx('Chats at once')} info={tx('How many chats or agents can get answers at the same time. Each gets its own context, so more takes more memory.')}
          trailing={<select className="quiet-field w-auto! py-1! text-xs" aria-label={tx('Chats at once')} value={s.sessions} onChange={(e) => s.setSessions(Number(e.target.value))}>
            {[...new Set([...SESSION_STOPS, s.sessions])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}</option>)}</select>} />
        <Explained label={tx('Keep in memory')} info={tx('When needed lets the model go after it sits idle. Keep loaded holds it until you unload it. Pin also stops the computer from moving it out of RAM.')}
          trailing={<select className="quiet-field w-auto! py-1! text-xs" aria-label={tx('Keep in memory')} value={keepOf(params)} onChange={(e) => patch(keepParams(Number(e.target.value)))}>
            {KEEP_LABELS.map((l, i) => <option key={l} value={i}>{tx(l)}</option>)}</select>} />
      </FoldSub>}

      {(() => {
        const on = status.settings.autoload?.includes(model.id) ?? false;
        return <FoldSub title={tx('Start-up')} meta={on ? tx('Loads with the engine') : tx('Off')} data-panel-start>
          <Explained label={tx('Load when the engine starts')} info={tx('Comes up with these saved settings every time the engine does.')}
            trailing={<Toggle value={on} label={tx('Load when the engine starts')} onChange={(next) => void window.nekko.engineSetAutoload(model.id, next).then(updated, (e: unknown) => pushToast('error', e instanceof Error ? e.message : String(e)))} />} />
        </FoldSub>;
      })()}

      {tuned && !air && <Shown id="engine"><FoldSub title={tx('Expert')} data-panel-expert>
        <ExpertControls model={model} params={params} runOn={runOn} unified={unified} onChange={patch} onChangePlacement={s.patchCustom} />
      </FoldSub></Shown>}
    </div>

    <div className="pt-4">
      <button type="button" className="btn btn-ghost px-2! text-xs text-danger-text" disabled={actions.busy} data-panel-delete
        onClick={() => void actions.remove(model, { ask: true }).then(async () => { if (!(await window.nekko.engineModels()).some((m) => m.id === model.id)) onGone(); }).catch(() => undefined)}>{tx('Delete from this computer…')}</button>
    </div>
  </div>;
}
