import React from 'react';
import { fusionStrength, getModelPrice, modelPricing, type ModelInfo, type ProviderConfig, type SubscriptionLimits } from '@nekko-agent/shared';
import { ChevronIcon, CloseIcon, StarIcon } from '../../icons.js';
import { tx, useTexts } from '../../texts.js';
import { formatBytes, formatTokens } from '../runtimes/verdict.js';
import { Explained, Fact, MemoryUse } from './ModelDetailsParts.js';
import { ProviderUsageMeters } from './ProviderUsageMeters.js';
import type { LoadState, PickerServer } from './usePickerServers.js';

/** The details beside the list: a head that stays put, and what it heads scrolling under it. */
export function ModelPane({ name, sub, loaded, starred, isDefault, onStar, onDefault, onClose, back, children }: {
  name: string;
  /** Where it is and how it stands, in a line. */
  sub?: React.ReactNode;
  /** Shows the dot of a model in memory. */
  loaded?: boolean;
  starred?: boolean;
  isDefault?: boolean;
  onStar?: () => void;
  onDefault?: () => void;
  onClose: () => void;
  /** On a narrow window the details replace the list: the way back stands where × would. */
  back: boolean;
  children: React.ReactNode;
}) {
  useTexts();
  const icon = 'btn btn-ghost h-7 min-h-7! w-7 shrink-0 p-0! touch:h-11 touch:min-h-11! touch:w-11';
  return <section aria-label={tx('Model details: {name}', { name })} className="flex h-full min-h-0 min-w-0 flex-col" data-model-pane={name}>
    <header className="shrink-0 px-4 pb-2 pt-1" style={{ borderBottom: '1px solid var(--line)' }} data-model-pane-head>
      <div className="flex min-h-8 min-w-0 items-center gap-1">
        {back && <button type="button" className={icon} aria-label={tx('Back to the list')} title={tx('Back to the list')} onClick={onClose} data-model-pane-back><ChevronIcon className="size-4 rotate-180" aria-hidden="true" /></button>}
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold text-ink" title={name}>{name}</h3>
        {onDefault && (isDefault ? <span className="shrink-0 px-2 text-xs text-accent">{tx('Default')}</span>
          : <button type="button" className="btn btn-ghost shrink-0 px-2! text-xs" onClick={onDefault}>{tx('Make default')}</button>)}
        {onStar && <button type="button" className={`${icon} ${starred ? 'text-accent' : 'text-ink-faint'}`} aria-pressed={!!starred} aria-label={starred ? tx('Unstar {name}', { name }) : tx('Star {name}', { name })} title={starred ? tx('Unstar') : tx('Star')} onClick={onStar}>
          <StarIcon className="size-4" filled={!!starred} /></button>}
        {!back && <button type="button" className={`${icon} text-ink-faint`} aria-label={tx('Close details')} title={tx('Close details')} onClick={onClose} data-model-pane-close><CloseIcon className="size-4" aria-hidden="true" /></button>}
      </div>
      {sub && <p className="flex min-w-0 items-center gap-1.5 text-xs text-ink-faint" role="status">
        {loaded !== undefined && <span className="size-1.5 shrink-0 rounded-full" style={{ background: loaded ? 'var(--success)' : 'var(--ink-faint)' }} aria-hidden="true" />}
        <span className="min-w-0 truncate">{sub}</span></p>}
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 pt-3" data-model-pane-scroll>{children}</div>
  </section>;
}

const perMillion = (usd: number) => tx('${price} per million', { price: usd < 1 ? usd.toFixed(2) : Number(usd.toFixed(2)) });

/** What a cloud model costs and can hold, and what is left of the account it runs on. */
export function CloudModelPanel({ provider, model, use, blocked, planNote, effort, limits, answered, hasLimits }: {
  provider: ProviderConfig; model: ModelInfo; use: React.ReactNode;
  /** Why it cannot run now. */
  blocked?: string;
  planNote?: string;
  /** The chat's effort slider, when these are the details of its model. */
  effort?: React.ReactNode;
  limits?: SubscriptionLimits; answered: boolean; hasLimits: boolean;
}) {
  useTexts();
  const listed = modelPricing(model);
  const known = getModelPrice(model.id);
  const price = listed ?? known;
  const cached = listed ? undefined : known?.cacheRead;
  const { tier, canLead, canSubagent } = fusionStrength(model);
  return <div data-cloud-panel={model.id}>
    <div className="flex flex-wrap items-center gap-2">{use}</div>
    {blocked && <p className="pt-2 text-xs text-danger-text" role="status">{blocked}</p>}
    {effort && <div className="-mx-2 pt-3">{effort}</div>}
    <p className="pb-1 pt-4 text-xs font-semibold text-ink-soft">{tx('About')}</p>
    <dl>
      {model.contextLength ? <Fact label={tx('Context window')}>{tx('{tokens} tokens', { tokens: formatTokens(model.contextLength) })}</Fact> : null}
      {planNote && <Fact label={tx('On your plan')}>{planNote}</Fact>}
      {price && <>
        <Fact label={provider.auth === 'subscription' || provider.kind === 'claude-code' ? tx('Input, at API prices') : tx('Input')}>{perMillion(price.input)}</Fact>
        <Fact label={provider.auth === 'subscription' || provider.kind === 'claude-code' ? tx('Output, at API prices') : tx('Output')}>{perMillion(price.output)}</Fact>
        {cached !== undefined && <Fact label={tx('Cached input')}>{perMillion(cached)}</Fact>}
      </>}
      {tier && <Fact label={tx('Strength')} title={tx('How Automatic ranks it')}>{`${tier[0]!.toUpperCase()}${tier.slice(1)}, ${canLead ? tx('can lead a chat') : canSubagent ? tx('subagents only') : tx('too small for agent work')}`}</Fact>}
      <Fact label={tx('Model ID')}>{model.id}</Fact>
    </dl>
    {hasLimits && <div className="-mx-3 pt-4">
      <p className="px-3 pb-2 text-xs font-semibold text-ink-soft">{tx('Usage on this account')}</p>
      <ProviderUsageMeters limits={limits} answered={answered} />
    </div>}
  </div>;
}

/**
 * A model on another computer, or on a server Nekko does not run. Its settings
 * are that computer's; what can be done from here is use it, load it where
 * that is allowed, and go to its page.
 */
export function OtherLocalPanel({ model, use, state, progress, server, canLoad, locked, onLoad, onUnload, computer, onManage, onDelete }: {
  model: ModelInfo; use: React.ReactNode; state: LoadState; progress?: number; server?: PickerServer;
  canLoad: boolean;
  /** That computer keeps its Model Server's choices to itself. */
  locked: boolean;
  onLoad: () => void; onUnload: () => void;
  computer?: string; onManage?: () => void; onDelete?: () => void;
}) {
  useTexts();
  const d = model.details;
  const loaded = state === 'loaded';
  const busy = state === 'loading' || state === 'unloading';
  const resident = server?.resident.get(model.id);
  const held = resident?.vramBytes ?? model.vramBytes;
  const shared = !!server?.pools.some((p) => p.shared);
  const path = d?.path;
  return <div data-other-local-panel={model.id}>
    <div className="flex flex-wrap items-center gap-2">
      {use}
      {canLoad && <button type="button" className="btn" data-panel-load aria-disabled={busy || undefined} onClick={() => { if (!busy) (loaded ? onUnload : onLoad)(); }}>
        {state === 'loading' ? (progress !== undefined ? tx('Loading {n}%', { n: Math.round(progress * 100) }) : tx('Loading…')) : state === 'unloading' ? tx('Unloading…') : loaded ? tx('Unload') : tx('Load now')}
      </button>}
    </div>
    {locked && computer && <p className="pt-2 text-2xs text-ink-faint">{tx('{name} does not let other devices load models. Change that in its Model Server settings.', { name: computer })}</p>}
    {!!server?.pools.length && <div className="pt-4">
      <Explained strong label={tx('Memory in use')} info={shared
        ? tx('This computer’s GPU and processor share one memory, so VRAM here is the part of the RAM the GPU holds. What a model takes counts in both.')
        : tx('VRAM is the graphics card’s own memory, where a model runs fastest. RAM is the computer’s. A model can fit in one and crowd the other.')} />
      <MemoryUse pools={server.pools} own={loaded && held ? { vram: held, ...(shared ? { ram: held } : {}) } : null} loaded />
    </div>}
    <p className="pb-1 pt-4 text-xs font-semibold text-ink-soft">{tx('About')}</p>
    <dl>
      {(d?.parameterSize || d?.params || d?.parameter_size) && <Fact label={tx('Parameters')}>{d.parameterSize || d.params || d.parameter_size}</Fact>}
      {(resident?.contextLength ?? model.config?.contextTokens) ? <Fact label={tx('Context')}>{formatTokens((resident?.contextLength ?? model.config!.contextTokens)!)}</Fact> : null}
      {model.contextLength ? <Fact label={tx('Longest context')}>{formatTokens(model.contextLength)}</Fact> : null}
      {(d?.quantization || d?.quantization_level || model.sizeBytes) ? <Fact label={tx('File')}>{[d?.quantization || d?.quantization_level, model.sizeBytes ? formatBytes(model.sizeBytes) : null].filter(Boolean).join(' · ')}</Fact> : null}
      {model.config?.draftModelId && <Fact label={tx('Draft model')}>{model.config.draftModelId}</Fact>}
      {path ? <Fact label={tx('File path')}>{path}</Fact> : <Fact label={tx('Model ID')}>{model.id}</Fact>}
    </dl>
    {(onManage || onDelete) && <div className="flex flex-wrap items-center gap-2 pt-4">
      {onManage && computer && <button type="button" className="btn text-xs" onClick={onManage}>{tx('Manage models on {computer}', { computer })}</button>}
      {onDelete && computer && <button type="button" className="btn btn-ghost px-2! text-xs text-danger-text" onClick={onDelete} data-panel-delete>{tx('Delete from {computer}…', { computer })}</button>}
    </div>}
  </div>;
}
