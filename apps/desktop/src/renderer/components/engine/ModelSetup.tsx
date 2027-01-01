import { useState } from 'react';
import type { EngineLoadPreset, EngineOption, LocalModel } from '@nekko-agent/shared';
import { engineDraftsByDefault } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { formatBytes } from '../runtimes/verdict.js';
import { readsFormat, SupportedEngines } from './SupportedEngines.js';
import { dflash2DraftName, draftModelCandidates, isStockDflash2Target, namedDraftsNotRunnable } from './draftModels.js';
import { tx, useTexts } from '../../texts.js';

/** The engines that read a file of this format; the load picks between them. */
export function enginesFor(model: Pick<LocalModel, 'format'>, engines: EngineOption[]): EngineOption[] {
  return engines.filter(e => e.installed && e.state === 'usable' && readsFormat(e.id, model.format));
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
export function ModelSetup({ variants, models, engines, onChanged, modelKey, savePreset }: {
  modelKey?: string | null;
  /** The family's runnable files, biggest loaded first. */
  variants: LocalModel[];
  /** Everything on disk, where drafts are found. */
  models: LocalModel[];
  engines: EngineOption[];
  onChanged: () => void;
  savePreset?: (id: string, patch: EngineLoadPreset) => Promise<void>;
}) {
  useTexts();
  const pushToast = useStore((s) => s.pushToast);
  const [variantId, setVariantId] = useState(variants[0]?.id);
  const [saving, setSaving] = useState(false);
  const variant = variants.find((m) => m.id === variantId) ?? variants[0];
  if (!variant) return null;
  const preset = variant.preset ?? {};
  const engine = engineOf(variant, engines);
  const drafts = draftModelCandidates(variant, models);
  const blocked = namedDraftsNotRunnable(variant, models);
  const heads = drafts.filter(dflash2DraftName);
  const byDefault = isStockDflash2Target(variant) && preset.speculative !== false && variant.format !== 'mlx' && engineDraftsByDefault();
  const draft = byDefault && preset.draftModelId === undefined && heads.length ? heads[0].id : preset.speculative === false ? '' : preset.draftModelId ?? '';

  const save = async (patch: Partial<EngineLoadPreset>) => {
    setSaving(true);
    try {
      if (savePreset) await savePreset(variant.id, patch);
      else await window.nekko.engineSaveModelPreset(variant.id, { ...preset, ...patch });
      onChanged();
    } catch {
      pushToast('error', tx('Couldn’t save the setup for {model}.', { model: variant.name }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="models-setup" data-model-setup>
        {variants.length > 1 && (
          <label className="models-setup-field">
            <span>{tx('Variant')}</span>
            <select className="quiet-field" value={variant.id} onChange={(e) => setVariantId(e.target.value)} aria-label={tx('Variant to set up')}>
              {variants.map((m) => <option key={m.id} value={m.id}>{m.quantization ?? m.name}</option>)}
            </select>
          </label>
        )}
        <label className="models-setup-field">
          <span>{tx('Draft model')}</span>
          {drafts.length || blocked.length || draft ? (
            <select className="quiet-field" value={draft} disabled={saving} aria-label={tx('Draft model')} data-model-setup-draft
              onChange={(e) => {
                const id = e.target.value || (byDefault ? '' : undefined);
                void save({ draftModelId: id, ...(id ? { speculative: undefined } : {}) });
              }}>
              <option value="">{tx('None')}</option>
              {draft && !drafts.some((m) => m.id === draft) && <option value={draft} disabled>{tx('Saved draft unavailable')}</option>}
              {drafts.map((m) => <option key={m.id} value={m.id}>{draftLabel(m, drafts)}</option>)}
              {blocked.map((m) => <option key={m.id} value={m.id} disabled>{tx('{name} (this pairing cannot load yet)', { name: m.name })}</option>)}
            </select>
          ) : (
            <span className="models-setup-value text-ink-faint" data-model-setup-draft>{tx('None on this machine')}</span>
          )}
        </label>
      </div>
      {variant.modality !== 'image' && <SupportedEngines key={variant.id} model={variant} modelKey={modelKey} engines={engines} selected={engine?.id}
        onSelect={id => void save({ engine: id })} saving={saving} onChanged={onChanged} />}
    </>
  );
}

/** A draft's name in the menu, with its quantization or size when another draft has the same name. */
export function draftLabel(m: LocalModel, all: LocalModel[]): string {
  const name = (x: LocalModel) => dflash2DraftName(x) ?? x.name;
  return all.some((o) => o.id !== m.id && name(o) === name(m)) ? `${name(m)} · ${m.quantization ?? formatBytes(m.sizeBytes)}` : name(m);
}
