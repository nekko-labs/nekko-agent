import { useState } from 'react';
import type { ChatEngineId, EngineLoadPreset, EngineOption, LocalModel } from '@nekko-agent/shared';
import { engineDraftsByDefault } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { formatBytes } from '../runtimes/verdict.js';
import { pickableEngines } from './EngineInUseLine.js';
import { dflash2DraftName, draftModelCandidates, isStockDflash2Target, namedDraftsNotRunnable } from './draftModels.js';

/** The engines that read a file of this format; the load picks between them. */
export function enginesFor(model: Pick<LocalModel, 'format'>, engines: EngineOption[]): EngineOption[] {
  const format = model.format ?? 'gguf';
  if (format === 'gguf') return pickableEngines(engines).filter((e) => e.id === 'llama' || e.id === 'flyx' || e.id === 'bloomery');
  const only: Partial<Record<string, ChatEngineId>> = { mlx: 'mlx', safetensors: 'airllm', basalt: 'basalt' };
  return engines.filter((e) => e.id === only[format]);
}

/** The engine a model loads on: its own choice when that is still installed, else the one in use. */
export function engineOf(model: Pick<LocalModel, 'format' | 'preset'>, engines: EngineOption[]): EngineOption | undefined {
  const options = enginesFor(model, engines);
  return options.find((e) => e.id === model.preset?.engine) ?? options.find((e) => e.inUse) ?? options[0];
}

/**
 * The top of an opened model: which variant, engine and draft model it loads
 * with, side by side, so a combination is one glance and three picks. Each
 * pick is saved to that variant's load settings, which every load uses (the
 * drawer below, a chat, the engine starting).
 */
export function ModelSetup({ variants, models, engines, onChanged, draftsToGet = [], onOpenFamily }: {
  /** The family's runnable files, biggest loaded first. */
  variants: LocalModel[];
  /** Everything on disk, where drafts are found. */
  models: LocalModel[];
  engines: EngineOption[];
  onChanged: () => void;
  /** Drafts named for this model that are on Hugging Face but not here yet: family key and name. */
  draftsToGet?: { key: string; name: string }[];
  onOpenFamily?: (key: string) => void;
}) {
  const pushToast = useStore((s) => s.pushToast);
  const [variantId, setVariantId] = useState(variants[0]?.id);
  const [saving, setSaving] = useState(false);
  const variant = variants.find((m) => m.id === variantId) ?? variants[0];
  if (!variant) return null;
  const preset = variant.preset ?? {};
  const options = enginesFor(variant, engines);
  const engine = engineOf(variant, engines);
  const drafts = draftModelCandidates(variant, models);
  const blocked = namedDraftsNotRunnable(variant, models);
  const heads = drafts.filter(dflash2DraftName);
  const byDefault = isStockDflash2Target(variant) && preset.speculative !== false && variant.format !== 'mlx' && engineDraftsByDefault();
  const draft = byDefault && preset.draftModelId === undefined && heads.length ? heads[0].id : preset.speculative === false ? '' : preset.draftModelId ?? '';

  const save = async (patch: Partial<EngineLoadPreset>) => {
    setSaving(true);
    try {
      await window.nekko.engineSaveModelPreset(variant.id, { ...preset, ...patch });
      onChanged();
    } catch {
      pushToast('error', `Couldn’t save the setup for ${variant.name}.`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="models-setup" data-model-setup>
      {variants.length > 1 && (
        <label className="models-setup-field">
          <span>Variant</span>
          <select className="quiet-field" value={variant.id} onChange={(e) => setVariantId(e.target.value)} aria-label="Variant to set up">
            {variants.map((m) => <option key={m.id} value={m.id}>{m.quantization ?? m.name}</option>)}
          </select>
        </label>
      )}
      <label className="models-setup-field">
        <span>Engine</span>
        {options.length > 1 ? (
          <select className="quiet-field" value={engine?.id ?? ''} disabled={saving} aria-label="Engine" data-model-setup-engine
            onChange={(e) => void save({ engine: e.target.value as ChatEngineId })}>
            {options.map((e) => <option key={e.id} value={e.id}>{e.name}{e.version ? ` ${e.version}` : ''}</option>)}
          </select>
        ) : (
          <span className="models-setup-value" data-model-setup-engine>{engine ? `${engine.name}${engine.version ? ` ${engine.version}` : ''}` : 'No engine installed'}</span>
        )}
      </label>
      <label className="models-setup-field">
        <span>Draft model</span>
        {drafts.length || blocked.length || draft ? (
          <select className="quiet-field" value={draft} disabled={saving} aria-label="Draft model" data-model-setup-draft
            onChange={(e) => {
              const id = e.target.value || (byDefault ? '' : undefined);
              void save({ draftModelId: id, speculative: id ? undefined : preset.speculative });
            }}>
            <option value="">None</option>
            {draft && !drafts.some((m) => m.id === draft) && <option value={draft} disabled>Saved draft unavailable</option>}
            {drafts.map((m) => <option key={m.id} value={m.id}>{draftLabel(m, drafts)}</option>)}
            {blocked.map((m) => <option key={m.id} value={m.id} disabled>{m.name} (this pairing cannot load yet)</option>)}
          </select>
        ) : (
          <span className="models-setup-value text-ink-faint" data-model-setup-draft>None on this machine</span>
        )}
      </label>
      {draftsToGet.length > 0 && (
        <p className="models-setup-note">
          A draft for this model is on Hugging Face:{' '}
          {draftsToGet.map((d, i) => <span key={d.key}>{i > 0 && ', '}<button type="button" className="text-accent hover:underline" onClick={() => onOpenFamily?.(d.key)} data-model-setup-get-draft>{d.name}</button></span>)}
        </p>
      )}
    </div>
  );
}

/** A draft's name in the menu, with its quantization or size when another draft has the same name. */
export function draftLabel(m: LocalModel, all: LocalModel[]): string {
  const name = (x: LocalModel) => dflash2DraftName(x) ?? x.name;
  return all.some((o) => o.id !== m.id && name(o) === name(m)) ? `${name(m)} · ${m.quantization ?? formatBytes(m.sizeBytes)}` : name(m);
}
