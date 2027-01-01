import React, { useEffect, useRef, useState } from 'react';
import type { FusionRole, FusionSettings, FusionSide, FusionStrategy, ModelInfo, ProviderConfig } from '@nekko-agent/shared';
import { FUSION_APPROACHES, fusionApproach, fusionExclusionPatch, fusionIncludes, fusionLead, fusionStrength, isChatModel, suggestedFusionExclusions } from '@nekko-agent/shared';
import { openSettingsGroup } from '../../settingsIndex.js';
import { CheckIcon, CloudIcon, LaptopIcon } from '../../icons.js';
import { FusionIcon } from '../../gentleface-icons.js';
import { QuietTabs } from '../primitives/Quiet.js';
import { modelRowLabel, servesLocalModels } from './modelPickerInteractions.js';

/** What the picker has listed: every provider with the models it answered with. */
export type FusionCatalog = { provider: ProviderConfig; models: ModelInfo[] }[];

type Entry = { key: string; provider: ProviderConfig; model: ModelInfo; local: boolean; name: string; canLead: boolean; canSubagent: boolean; tier?: string };

/** The chat models Fusion can weigh, with what each is strong enough for. */
export function fusionEntries(catalog: FusionCatalog, fusion?: FusionSettings): Entry[] {
  return catalog.flatMap(({ provider, models }) => {
    const local = servesLocalModels(provider);
    return models.filter(isChatModel).map((model) => {
      const strength = fusionStrength(model, fusion?.modelTiers);
      return {
        key: `${provider.id}::${model.id}`, provider, model, local, name: modelRowLabel(model, local).name,
        // A cloud model of any classified tier can take a quick turn; a local one leads only from Medium up.
        canLead: local ? strength.canLead : !!strength.tier, canSubagent: strength.canSubagent, tier: strength.tier,
      };
    });
  });
}

/** Seed each unset role independently. A saved empty list is a deliberate “all”. */
export function fusionStarterSettings(catalog: FusionCatalog, settings: FusionSettings | undefined, favorites: string[], recent: string[]): FusionSettings {
  const entries = fusionEntries(catalog, settings).filter((e) => e.model.availability?.status !== 'blocked');
  const excluded = { ...settings?.excluded };
  for (const role of ['lead', 'subagents'] as const) {
    if (excluded[role]) continue;
    const pools = catalog.map(({ provider }) => ({ providerId: provider.id, local: servesLocalModels(provider),
      models: entries.filter((e) => e.provider === provider && (role === 'lead' ? e.canLead : e.canSubagent)).map((e) => e.model) }));
    if (pools.some((p) => p.models.length)) excluded[role] = suggestedFusionExclusions(pools, favorites, recent);
  }
  return excluded.lead || excluded.subagents ? { ...settings, excluded } : settings ?? {};
}

const RANK: Record<string, number> = { small: 1, medium: 2, large: 3, frontier: 4 };
const strongest = (list: Entry[]) => [...list].sort((a, b) => (RANK[b.tier ?? ''] ?? 0) - (RANK[a.tier ?? ''] ?? 0) || Number(!!b.model.loaded) - Number(!!a.model.loaded))[0];
const tierWord = (tier?: string) => (tier ? tier[0]!.toUpperCase() + tier.slice(1) : '');

/**
 * The one line under Lead and under Subagents: what the preference means on
 * this machine right now, because preferring local only helps when a local
 * model is strong enough for the job.
 */
export function fusionStatus(entries: Entry[], fusion: FusionSettings | undefined, subagents: FusionSide): {
  hasLocal: boolean;
  lead: { tone: 'ok' | 'warn'; text: string; fix?: boolean };
  subagents: { tone: 'ok' | 'warn'; text: string };
} {
  const local = entries.filter((e) => e.local);
  const leaders = local.filter((e) => e.canLead && fusionIncludes(fusion, 'lead', e.key));
  const workers = local.filter((e) => e.canSubagent && fusionIncludes(fusion, 'subagents', e.key));
  const best = strongest(leaders);
  const lead: ReturnType<typeof fusionStatus>['lead'] = fusionLead(fusion) === 'cloud'
    ? { tone: 'ok', text: best ? `Your cloud models lead. ${best.name} could lead everyday tasks too.` : 'Your cloud models lead.' }
    : best
      ? { tone: 'ok', text: `${best.name} leads everyday tasks. Harder ones go to cloud.` }
      : { tone: 'warn', fix: true, text: local.length
        ? `No local model can lead yet: ${strongest(local)!.name} is too small to drive a chat. Cloud leads until one can.`
        : 'No local model can lead yet. Cloud leads until one can.' };
  const sub: ReturnType<typeof fusionStatus>['subagents'] = subagents === 'cloud'
    ? { tone: 'ok', text: 'Subagents run on a lighter cloud model.' }
    : workers.length === 1
      ? { tone: 'ok', text: `${workers[0]!.name} takes subagent jobs. Bigger ones go to cloud.` }
      : workers.length
        ? { tone: 'ok', text: `${workers.length} local models are strong enough. Bigger jobs still go to cloud.` }
        : { tone: 'warn', text: 'No local model can run subagents yet. They run on cloud.' };
  return { hasLocal: local.length > 0, lead, subagents: sub };
}

/**
 * The model picker's third column (#4527): Fusion, the easy way to run a chat.
 * The switch keeps the chat’s model choice independent. The Approach, where
 * the lead and subagents come from first, and which models take part sit below it.
 * A chat on Fusion limited to its own provider (an old Auto chat, an offline
 * or incognito one) says so and offers the rest.
 */
export function FusionColumn({
  mode, homeLabel, next, unavailable, loading = false, onClearPrimary, onToggle, onAllowAll, fusion, onFusion, subagents, onSubagents, showSubagents, subagentNote, catalog, onOpenModels,
}: {
  mode: 'off' | 'provider' | 'all';
  /** The chat's provider, named for a Fusion chat that stays on it. */
  homeLabel: string;
  /** What Fusion will send the next message to, and why; undefined while the chat has a primary model or nothing can answer. */
  next?: { name: string; reason: string };
  /** Why Fusion can't route across providers in this chat (offline, incognito), or undefined when it can. */
  unavailable?: string;
  loading?: boolean;
  /** Present when the chat has a primary model it can clear without leaving Fusion. */
  onClearPrimary?: () => void;
  onToggle: (on: boolean) => void;
  onAllowAll: () => void;
  fusion: FusionSettings | undefined;
  onFusion: (next: FusionSettings) => void;
  subagents: FusionSide;
  onSubagents: (side: FusionSide) => void;
  /** Off where no subagents run (a subagent's own chat, Solo). */
  showSubagents: boolean;
  /** Said instead of the Subagents choice when something else decides (Claude Code, a saved exact model). */
  subagentNote?: string;
  catalog: FusionCatalog;
  onOpenModels: () => void;
}) {
  const [view, setView] = useState<'main' | 'models'>('main');
  const entries = fusionEntries(catalog, fusion);
  const status = fusionStatus(entries, fusion, subagents);
  const approach = fusionApproach(fusion);
  const setApproach = (strategy: FusionStrategy) => onFusion({ ...fusion, strategy });
  // A saved Local first becomes Balanced with Lead on Local, so the two never disagree.
  const setLead = (lead: FusionSide) => onFusion({ ...fusion, lead, ...(fusion?.strategy === 'local-first' ? { strategy: 'balanced' as const } : {}) });
  const inUse = entries.filter((e) => fusionIncludes(fusion, 'lead', e.key) && e.canLead || fusionIncludes(fusion, 'subagents', e.key) && e.canSubagent).length;
  const usable = entries.filter((e) => e.canLead || e.canSubagent).length;

  if (view === 'models') return <FusionModels entries={entries} fusion={fusion} onFusion={onFusion} onBack={() => setView('main')} />;

  const on = mode !== 'off';
  return (
    <section aria-label="Automatic" className="min-w-0 px-1 pb-1" data-fusion-column data-fusion-mode={mode}>
      <h3 className="quiet-group-label-dense flex shrink-0 items-center gap-1.5 px-3 pb-2">
        <FusionIcon className={`h-3.5 w-3.5 shrink-0 ${on ? 'text-accent' : ''}`} />Automatic
        {!on && <span className="ml-auto font-normal text-2xs text-info" data-fusion-recommended>Recommended</span>}
      </h3>
      <div className="flex min-w-0 items-center gap-2 px-3 pb-1">
        <span className="min-w-0 flex-1 text-base font-semibold text-ink">{on ? 'Nekko decides' : 'Let Nekko decide'}</span>
        <button type="button" role="switch" aria-checked={on} aria-label="Automatic for this chat"
          title={on ? 'Turn Automatic off and stay on one model' : unavailable ?? (loading ? 'Loading available models…' : 'Turn Automatic on for this chat')}
          className="quiet-switch shrink-0" disabled={!on && (!!unavailable || loading)} onClick={() => onToggle(!on)} />
      </div>
      <p className="px-3 pb-1 text-xs text-ink-soft" title={on ? next?.reason : undefined} data-fusion-pitch>
        {on && next && !unavailable ? <><span className="font-medium text-ink">{next.name}</span> answers your next message. Pick a model to stay on it.</>
          : mode === 'all' ? 'Choose a primary model, or let Nekko route each prompt.'
          : mode === 'provider' ? unavailable ?? `Stays on ${homeLabel}.`
          : unavailable ?? 'Nekko reads each prompt and sends it to the best agents and models for the job, with lighter work going to subagents. No need to know which model is which.'}
      </p>
      {on && onClearPrimary && <button type="button" className="quiet-row text-xs text-ink-soft" onClick={onClearPrimary}>Clear primary model</button>}
      {mode === 'provider' && !unavailable && <button type="button" className="quiet-row text-2xs text-accent" onClick={onAllowAll} disabled={loading} data-fusion-allow-all>Use every provider <span aria-hidden="true">›</span></button>}

      <div className="pt-3" role="radiogroup" aria-label="Automatic approach" data-fusion-approach>
        <p className="quiet-group-label-dense px-3 pb-1">Approach</p>
        <div className="grid grid-cols-2 gap-1 px-1">
          {FUSION_APPROACHES.map((a) => {
            const picked = a.id === approach;
            return (
              <button key={a.id} type="button" role="radio" aria-checked={picked} onClick={() => setApproach(a.id)}
                className={`min-w-0 rounded-lg px-2.5 py-1.5 text-left transition-colors fusion-approach ${picked ? 'bg-accent-soft' : ''}`}>
                <span className={`flex items-center gap-1.5 text-xs font-medium ${picked ? 'text-accent' : 'text-ink'}`}>
                  <span className="min-w-0 flex-1 truncate">{a.label}</span>
                  {picked && <CheckIcon className="h-3 w-3 shrink-0" aria-hidden="true" />}
                </span>
                <span className="block text-2xs leading-snug text-ink-faint">{a.description}</span>
              </button>
            );
          })}
        </div>
      </div>

      {mode === 'all' && (status.hasLocal ? <>
        <div className="pt-3" data-fusion-lead>
          <p className="quiet-group-label-dense px-3 pb-1">Lead</p>
          <SidePicker label="Lead prefers" value={fusionLead(fusion)} onChange={setLead} />
          <StatusLine tone={status.lead.tone} text={status.lead.text} />
          {status.lead.fix && <button type="button" className="quiet-row text-2xs text-accent" onClick={onOpenModels}>Find a model that fits this computer <span aria-hidden="true">›</span></button>}
        </div>
        {showSubagents && <div className="pt-3" data-fusion-subagents>
          <p className="quiet-group-label-dense px-3 pb-1">Subagents</p>
          {subagentNote ? <StatusLine tone="ok" text={subagentNote} /> : <>
            <SidePicker label="Subagents prefer" value={subagents} onChange={onSubagents} />
            <StatusLine tone={status.subagents.tone} text={status.subagents.text} />
          </>}
        </div>}
      </> : <div className="pt-3" data-fusion-no-local>
        <StatusLine tone="info" text="Nekko uses your cloud models. Add a local model to run work on this computer for free." />
        <button type="button" className="quiet-row text-2xs text-accent" onClick={onOpenModels}>Get a local model <span aria-hidden="true">›</span></button>
      </div>)}

      <div className="pt-2">
        {mode === 'off'
          ? <button type="button" className="quiet-row text-2xs text-ink-faint" onClick={() => setView('models')}>Change what Nekko uses <span aria-hidden="true">›</span></button>
          : <button type="button" className="quiet-row text-xs" onClick={() => setView('models')} data-fusion-models-row>
              <span className="flex-1 text-ink">Models Nekko can use</span>
              <span className="shrink-0 text-ink-soft" data-fusion-models-count>{inUse} of {usable} <span aria-hidden="true">›</span></span>
            </button>}
        {mode !== 'off' && <button type="button" className="quiet-row text-2xs text-ink-faint" onClick={() => openSettingsGroup('fusion-routing')}>
          Model tiers and routing settings <span aria-hidden="true">›</span>
        </button>}
      </div>
    </section>
  );
}

function SidePicker({ label, value, onChange }: { label: string; value: FusionSide; onChange: (side: FusionSide) => void }) {
  return (
    <div className="flex min-w-0 items-center gap-2 px-3 py-1 text-xs">
      <span className="flex-1 text-ink">Prefer</span>
      <QuietTabs<FusionSide> role="radiogroup" label={label} value={value} onChange={onChange} className="shrink-0" items={[
        { value: 'cloud', label: 'Cloud', icon: <CloudIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> },
        { value: 'local', label: 'Local', icon: <LaptopIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> },
      ]} />
    </div>
  );
}

function StatusLine({ tone, text }: { tone: 'ok' | 'warn' | 'info'; text: string }) {
  const dot = tone === 'warn' ? 'var(--warning)' : tone === 'info' ? 'var(--info)' : 'var(--success)';
  return (
    <p role="status" className={`flex gap-2 px-3 pb-1 text-2xs leading-snug ${tone === 'warn' ? 'text-warning-text' : 'text-ink-faint'}`} data-fusion-status={tone}>
      <span className="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: dot }} aria-hidden="true" />
      <span className="min-w-0">{text}</span>
    </p>
  );
}

/** A real checkbox that can show "some ticked". */
function Check({ checked, mixed = false, disabled, label, onChange }: { checked: boolean; mixed?: boolean; disabled?: boolean; label: string; onChange: (next: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = mixed; }, [mixed]);
  return <input ref={ref} type="checkbox" className="fusion-check" checked={checked} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.checked)} />;
}

/**
 * Models Nekko can use, in place of the column: one list, a Lead and a
 * Subagents tick column. Each column's box sits right of its heading and ticks
 * or clears the whole column; every row's box lines up under it.
 */
function FusionModels({ entries, fusion, onFusion, onBack }: { entries: Entry[]; fusion: FusionSettings | undefined; onFusion: (next: FusionSettings) => void; onBack: () => void }) {
  const roles: FusionRole[] = ['lead', 'subagents'];
  const able = (e: Entry, role: FusionRole) => (role === 'lead' ? e.canLead : e.canSubagent);
  const on = (e: Entry, role: FusionRole) => able(e, role) && fusionIncludes(fusion, role, e.key);
  const column = (role: FusionRole) => {
    const list = entries.filter((e) => able(e, role));
    const ticked = list.filter((e) => on(e, role)).length;
    return { list, ticked, all: list.length > 0 && ticked === list.length, mixed: ticked > 0 && ticked < list.length };
  };
  const set = (role: FusionRole, keys: string[], include: boolean) => onFusion(fusionExclusionPatch(fusion, role, keys, include));
  const detail = (e: Entry) => {
    if (!e.tier) return 'No tier yet';
    if (!e.local) return `${e.provider.label} · ${tierWord(e.tier)}`;
    return e.canLead ? `${tierWord(e.tier)} · can lead` : `${tierWord(e.tier)} · subagents only`;
  };
  const groups = [...new Set(entries.map((e) => e.provider))];
  const lead = column('lead');
  const grid = 'grid grid-cols-[minmax(0,1fr)_76px_100px] items-center pr-3';
  return (
    <section aria-label="Models Nekko can use" className="flex min-h-32 min-w-0 flex-col px-1 pb-1" data-fusion-models>
      <button type="button" className="quiet-row shrink-0 text-xs font-semibold text-ink" onClick={onBack} data-fusion-models-back>
        <span aria-hidden="true">‹</span>Models Nekko can use
      </button>
      {/* Header and list reserve the same scrollbar gutter, so the header boxes stay over the row boxes when the list scrolls. */}
      <div className={`${grid} shrink-0 overflow-hidden py-1 text-2xs text-ink-soft [scrollbar-gutter:stable]`} role="row">
        <span className="pl-3">Model</span>
        {roles.map((role) => {
          const c = column(role);
          const name = role === 'lead' ? 'Lead' : 'Subagents';
          return <label key={role} className="flex items-center justify-end gap-1.5" data-fusion-column-head={role}>
            {name}<Check checked={c.all} mixed={c.mixed} disabled={!c.list.length} label={`All ${name.toLowerCase()} models`} onChange={(next) => set(role, c.list.map((e) => e.key), next)} />
          </label>;
        })}
      </div>
      {/* In a column of its own the list takes the height that is left, so it is the only scroller and its last row and the footer stay in view. Stacked, it is capped. */}
      <div className="max-h-80 min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable] [[data-model-fusion=column]_&]:max-h-none">
        {groups.map((provider) => {
          const rows = entries.filter((e) => e.provider === provider);
          const local = servesLocalModels(provider);
          const Icon = local ? LaptopIcon : CloudIcon;
          return <div key={provider.id} role="group" aria-label={provider.label}>
            <p className="flex items-center gap-1.5 px-3 pb-0.5 pt-2 text-2xs font-semibold text-ink-soft"><Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{provider.label}</p>
            {rows.map((e) => {
              const none = !e.canLead && !e.canSubagent;
              return <div key={e.key} className={grid} data-fusion-model={e.key}>
                <span className="flex min-w-0 flex-col py-1 pl-3">
                  <span className={`truncate text-xs ${none ? 'text-ink-faint' : 'text-ink'}`}>{e.name}</span>
                  {!e.tier
                    ? <button type="button" className="self-start text-2xs text-warning-text" onClick={() => openSettingsGroup('fusion-routing')}>No tier yet · Set one ›</button>
                    : <span className="truncate text-2xs text-ink-faint">{e.local && !e.canSubagent ? 'Too small for agent work' : detail(e)}</span>}
                </span>
                {roles.map((role) => <span key={role} className="flex justify-end">
                  <Check checked={on(e, role)} disabled={!able(e, role)} label={`${e.name}: ${role === 'lead' ? 'lead' : 'subagents'}`} onChange={(next) => set(role, [e.key], next)} />
                </span>)}
              </div>;
            })}
          </div>;
        })}
        {!entries.length && <p className="px-3 py-2 text-2xs text-ink-faint">Loading models…</p>}
      </div>
      <div className="flex shrink-0 gap-2 px-3 pt-2 text-2xs text-ink-faint" data-fusion-models-foot>
        {lead.list.length > 0 && lead.ticked === 0
          ? <span className="text-warning-text">Tick at least one Lead model. Until then Nekko can't pick a model for a prompt.</span>
          : <><span>Lead: {lead.ticked} · Subagents: {column('subagents').ticked}</span><span className="ml-auto">Applies to every chat using Automatic</span></>}
      </div>
    </section>
  );
}
