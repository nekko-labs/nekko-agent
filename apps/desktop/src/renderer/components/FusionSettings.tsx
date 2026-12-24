import React, { useEffect, useId, useState } from 'react';
import type { AppSettings, FusionStrategy, ModelCapability, ModelInfo } from '@nekko-agent/shared';
import { FUSION_APPROACHES, MODEL_CAPABILITIES, fusionApproach, modelCapability, isChatModel } from '@nekko-agent/shared';
import { MODEL_LIST_TIMEOUT_MS, withTimeout } from './agent-console/modelPickerInteractions.js';
import { msg, tx, useTexts } from '../texts.js';

const TIER_NAME: Record<ModelCapability, string> = { small: msg('Small'), medium: msg('Medium'), large: msg('Large'), frontier: msg('Frontier') };

export function FusionStrategyControl({ value, onChange }: { value: FusionStrategy; onChange: (value: FusionStrategy) => void }) {
  useTexts();
  const name = useId();
  return <fieldset aria-label={tx('Fusion approach')} aria-describedby={`${name}-detail`} className="min-w-0 text-xs">
    <legend className="mb-1 text-ink-soft">{tx('Approach')}</legend>
    <div className="grid gap-x-2 sm:grid-cols-2">
      {FUSION_APPROACHES.map((s) => <label key={s.id} className="quiet-row flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-ink-soft has-checked:text-ink">
        <input type="radio" className="shrink-0 accent-accent" name={name} value={s.id} checked={s.id === value} onChange={() => onChange(s.id)} />
        <span>{tx(s.label)}</span>
      </label>)}
    </div>
    <p id={`${name}-detail`} className="mt-1 text-2xs text-ink-faint">{tx('{approach}. Rules only; no extra model call.', { approach: tx(FUSION_APPROACHES.find((s) => s.id === value)?.description ?? '') })}</p>
  </fieldset>;
}

/** Ranking never grants permission: each chat still opts into Fusion separately. */
export function FusionSettingsControl({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => Promise<void> }) {
  useTexts();
  const [catalogs, setCatalogs] = useState<Record<string, ModelInfo[] | null>>({});
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    let live = true;
    for (const provider of settings.providers.filter((p) => p.enabled !== false)) {
      void withTimeout(window.nekko.listModels(provider.id), MODEL_LIST_TIMEOUT_MS)
        .then((models) => { if (live) setCatalogs((c) => ({ ...c, [provider.id]: models })); })
        .catch(() => { if (live) setCatalogs((c) => ({ ...c, [provider.id]: null })); });
    }
    return () => { live = false; };
  }, [open, settings.providers]);
  const save = (fusion: AppSettings['fusion']) => { setError(''); void update({ fusion }).catch((e) => setError(String(e))); };
  const classify = (model: ModelInfo, tier: string) => {
    const modelTiers = { ...settings.fusion?.modelTiers };
    const key = `${model.providerId}::${model.id}`;
    if (tier === 'suggested') delete modelTiers[key]; else modelTiers[key] = tier as ModelCapability;
    save({ ...settings.fusion, modelTiers });
  };
  return <section id="settings-fusion-routing" className="min-w-0" data-fusion-settings>
    <h3 className="text-sm font-medium">{tx('Fusion routing')}</h3>
    <p className="mb-3 mt-(--q-tight) text-xs text-ink-faint">These preferences apply only when a chat enables Fusion, also to the pictures and clips its agent makes when it names no model (a paid one still asks first). A Fusion chat limited to its own provider stays there, subagents included. Where the lead and subagents come from, and which models take part, are in the Fusion column of the model picker.</p>
    <FusionStrategyControl value={fusionApproach(settings.fusion)} onChange={(strategy) => save({ ...settings.fusion, strategy })} />
    <button type="button" className="quiet-row mt-3 text-xs" aria-expanded={open} onClick={() => setOpen(!open)}>{tx('Model capability tiers')} <span aria-hidden="true">{open ? '▾' : '▸'}</span></button>
    {open && <div className="mt-2 space-y-3" data-model-tier-editor>
      <p className="text-2xs text-ink-faint">{tx('Relative capability, not file size. Suggestions are heuristics, not benchmark guarantees. Unknown models need a classification for tier routing.')}</p>
      <input className="quiet-field w-full text-xs" aria-label={tx('Search model tiers')} placeholder={tx('Search models or providers')} value={query} onChange={(e) => setQuery(e.target.value)} />
      {settings.providers.filter((p) => p.enabled !== false).map((provider) => <div key={provider.id}>
        <p className="mb-1 text-2xs font-medium text-ink-soft">{provider.label}</p>
        {catalogs[provider.id] === undefined ? <p className="text-2xs text-ink-faint">{tx('Loading models…')}</p>
          : catalogs[provider.id] === null ? <p className="text-2xs text-ink-faint">{tx('Could not load this catalog. Close and reopen to retry.')}</p>
          : catalogs[provider.id]?.filter(isChatModel).filter((m) => `${provider.label} ${m.id} ${m.name}`.toLowerCase().includes(query.toLowerCase())).map((model) => {
            const capability = modelCapability(model, settings.fusion?.modelTiers);
            return <label key={model.id} className="flex min-w-0 items-center gap-2 py-2 text-xs">
              <span className="min-w-0 flex-1"><span className="block truncate">{model.name || model.id}</span><span className="block text-2xs text-ink-faint">{capability.source === 'user' ? tx('Your classification') : capability.source === 'suggested' ? tx('Suggested · {tier}', { tier: capability.tier! }) : tx('Unclassified')}</span></span>
              <select className="quiet-field w-auto max-w-[55%] shrink-0 text-xs" aria-label={tx('Capability for {provider}: {model}', { provider: provider.label, model: model.name || model.id })} value={capability.source === 'user' ? capability.tier : 'suggested'} onChange={(e) => classify(model, e.target.value)}>
                <option value="suggested">{capability.source === 'user' ? tx('Reset to suggested') : capability.tier ? tx('Suggested · {tier}', { tier: capability.tier! }) : tx('Unclassified')}</option>
                {MODEL_CAPABILITIES.map((tier) => <option key={tier} value={tier}>{tx(TIER_NAME[tier])}</option>)}
              </select>
            </label>;
          })}
      </div>)}
    </div>}
    {error && <p role="alert" className="mt-2 text-xs text-danger-text">{error}</p>}
  </section>;
}
