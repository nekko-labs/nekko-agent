import { useEffect, useState } from 'react';
import type { LoadParams, LocalModel, PlacementPlan } from '@nekko-agent/shared';
import { formatBytes, formatTokens } from '../runtimes/verdict.js';
import { ASPECT_COLOR, MemoryBar, Swatch } from './MemoryBar.js';
import { loadMemoryEstimate, pollLoadMemory, type LoadMemoryModel } from './loadMemory.js';
import type { Aspect, AspectPart } from './memoryBreakdown.js';
import { toPlacementRequest } from './loadSettings.js';
import { tx, useTexts } from '../../texts.js';

const PLAN_DEBOUNCE_MS = 150;
const PLAN_REFRESH_MS = 5000;

/** Replan for edits and changes in headroom. Never present an old request as the current configuration. */
export function useLoadPlacement(providerId: string, model: Pick<LocalModel, 'id' | 'layers' | 'format'>, params: LoadParams) {
  const { id, layers } = model;
  // The placement planner models GGUF only, not MLX, AirLLM or a Basalt pack.
  const mlx = model.format === 'mlx' || model.format === 'safetensors' || model.format === 'basalt';
  const [answer, setAnswer] = useState<{ params: LoadParams; modelId: string; providerId: string; layers?: number; plan: PlacementPlan | null }>();
  useEffect(() => mlx ? undefined : pollLoadMemory(
    async () => window.nekko.runtimePlace(providerId, id, toPlacementRequest(params, { layers })).catch(() => null),
    (plan) => setAnswer({ params, modelId: id, providerId, layers, plan }),
    PLAN_REFRESH_MS,
    PLAN_DEBOUNCE_MS,
  ), [mlx, providerId, id, layers, params]);
  const sameModel = !mlx && answer?.modelId === id && answer.providerId === providerId;
  const current = sameModel && answer.params === params && answer.layers === layers;
  const previous = sameModel && answer.layers === layers ? answer : null;
  return { plan: current ? answer.plan : null, hardware: previous?.plan ?? null, previous, pending: !mlx && !current };
}

const EMPTY_PARAMS: LoadParams = {};
const bytesIn = (part: AspectPart, key: 'vram' | 'ram') => key === 'vram' ? part.vramBytes : part.ramBytes;

export function LoadMemoryMeter({ model, plan = null, params = EMPTY_PARAMS, pending = false, previous }: {
  model: LoadMemoryModel;
  plan?: PlacementPlan | null;
  params?: LoadParams;
  pending?: boolean;
  previous?: { plan: PlacementPlan | null; params: LoadParams } | null;
}) {
  useTexts();
  const [hover, setHover] = useState<Aspect | null>(null);
  const image = model.modality === 'image';
  const estimate = loadMemoryEstimate(plan, params, model);
  const { totalBytes, context, mlxContext, unknownParts } = estimate;
  const prior = pending && !plan && previous?.plan ? previous : null;
  const graphPlan = prior?.plan ?? plan;
  const { parts, fileBytes } = prior ? loadMemoryEstimate(graphPlan, prior.params, model) : estimate;
  const unified = graphPlan?.unified ?? false;
  const pools = !graphPlan ? [] : ([
    { key: 'vram', label: unified ? tx('Unified memory') : 'VRAM', pool: graphPlan.vram },
    { key: 'ram', label: 'RAM', pool: graphPlan.ram },
  ] as const).filter(({ key }) => parts.some((part) => bytesIn(part, key) > 0));
  const diskOnly = totalBytes === null && fileBytes !== null && !parts.some((part) => part.aspect === 'weights');
  const fileLabel = image ? tx('Image model weights') : tx('Model weights');
  return (
    <section aria-label={tx('Memory')} className="mt-(--q-group) space-y-2" data-meter onMouseLeave={() => setHover(null)}>
      <div className="space-y-2" data-meter-configuration>
        <h4 className="text-xs font-medium">{tx('Configuration memory')}</h4>
        {prior && pools.length > 0 && <p className="text-xs text-ink-faint">{tx('Updating… showing the previous estimate.')}</p>}
        {pools.map(({ key, label, pool }) => {
          const own = parts.reduce((n, part) => n + bytesIn(part, key), 0);
          const over = plan?.verdict === 'wont-load' && own > pool.availBytes;
          return <div key={key} className="space-y-1" data-meter-bar={key}>
            <p className="flex flex-wrap justify-between gap-x-2 text-xs text-ink-soft">
              <span>{label}</span>{pool.totalBytes > 0 && <span>{tx('{size} capacity', { size: formatBytes(pool.totalBytes) })}</span>}
            </p>
            <MemoryBar segments={parts.map((part) => ({ key: part.aspect, bytes: bytesIn(part, key), color: ASPECT_COLOR[part.aspect],
              title: `${part.label} ${formatBytes(bytesIn(part, key))}: ${part.driver}`, slices: part.slices,
              dim: hover !== null && hover !== part.aspect, onHover: (on) => setHover(on ? part.aspect : null) }))}
              scaleBytes={Math.max(pool.totalBytes, own)} label={prior ? tx('{label}, previous estimate while updating', { label }) : tx('{label} for this configuration', { label })} over={over} />
          </div>;
        })}
        {diskOnly && <div className="space-y-1" data-meter-bar="disk">
          <p className="flex flex-wrap justify-between gap-x-2 text-xs text-ink-soft">
            <span>{tx('{label} on disk', { label: fileLabel })}</span><span>{formatBytes(fileBytes)}</span>
          </p>
          <MemoryBar segments={[{ key: 'weights', bytes: fileBytes, color: ASPECT_COLOR.weights, title: tx('{label}: {size} on disk', { label: fileLabel, size: formatBytes(fileBytes) }) }]}
            scaleBytes={fileBytes} label={tx('{label} on disk, not a RAM estimate', { label: fileLabel })} />
        </div>}
        {mlxContext && <div className="space-y-1" data-meter-bar="mlx-context">
          <p className="flex flex-wrap justify-between gap-x-2 text-xs text-ink-soft">
            <span>{tx('Context cache at selected length')}</span><span>≈ {formatBytes(mlxContext.bytes)}</span>
          </p>
          <MemoryBar segments={[{ key: 'context', bytes: mlxContext.bytes, color: ASPECT_COLOR.context, title: tx('Estimated cache when filled to the selected length') }]}
            scaleBytes={mlxContext.scaleBytes} label={tx('Estimated context cache relative to the model maximum')} />
        </div>}
        {!pools.length && !diskOnly && !mlxContext && <p className="text-xs text-ink-faint">{tx('No sizes available to graph.')}</p>}
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs" data-meter-total>
          <span className="font-medium">{tx('Configuration total')}</span>
          <span className="font-mono text-ink-soft">{totalBytes !== null ? `≈ ${formatBytes(totalBytes)}` : pending ? tx('Calculating…') : tx('Unknown')}</span>
        </div>
      </div>
      {totalBytes === null && <>
        {context && <p className="text-xs text-ink-soft" data-meter-context>
          {context.sessions > 1
            ? tx('Selected context: {tokens} tokens per session × {sessions} sessions', { tokens: formatTokens(context.perSession), sessions: context.sessions })
            : tx('Selected context: {tokens} tokens per session', { tokens: formatTokens(context.perSession) })}
        </p>}
        {!pending && <p className="text-xs text-ink-faint" data-meter-partial>{image
          ? tx('Partial breakdown. Memory depends on the supporting files, offload settings, and image size.')
          : plan?.reason === 'context-over-max' ? tx('That is more context than this model supports.')
          : mlxContext ? tx('Partial breakdown. The context cache grows as tokens are used; the track ends at the model maximum.')
          : tx('Partial breakdown. There is not enough information to estimate the full load.')}</p>}
        {!pending && unknownParts.length > 0 && <dl className="space-y-0.5 text-xs text-ink-faint">
          {unknownParts.map((label) => <div key={label} className="flex justify-between gap-x-2"><dt>{label}</dt><dd>{tx('Unknown')}</dd></div>)}
        </dl>}
      </>}
      {parts.length > 0 && <table className="w-full text-xs" data-meter-breakdown>
        <thead>
          <tr className="text-2xs text-ink-faint">
            <th className="pb-1 text-left font-normal">{tx('What uses it')}</th>
            {pools.map(({ key, label }) => <th key={key} className="w-20 pb-1 text-right font-normal">{label}</th>)}
          </tr>
        </thead>
        <tbody>
          {parts.map((part) => (
            <tr key={part.aspect} className="align-baseline transition-opacity duration-(--dur-fast)"
              style={{ opacity: hover !== null && hover !== part.aspect ? 0.45 : 1 }}
              onMouseEnter={() => setHover(part.aspect)} onMouseLeave={() => setHover(null)} data-meter-part={part.aspect}>
              <td className="py-0.5 pr-2">
                <span className="inline-flex items-baseline gap-2">
                  <span className="self-center"><Swatch color={ASPECT_COLOR[part.aspect]} /></span>
                  <span><span className="font-medium">{part.label}</span><span className="ml-2 text-ink-faint">{part.driver}</span></span>
                </span>
              </td>
              {pools.map(({ key }) => <td key={key} className="py-0.5 text-right font-mono text-2xs text-ink-faint">
                {bytesIn(part, key) > 0 ? formatBytes(bytesIn(part, key)) : '–'}
              </td>)}
            </tr>
          ))}
        </tbody>
      </table>}
      {!image && plan && (plan.disk.tableBytes > 0 || plan.disk.overflowBytes > 0) && (
        <p className="text-xs text-warning-text" data-meter-disk>
          {plan.disk.tableBytes > 0 && `${tx('Its lookup table ({size}) stays on your SSD.', { size: formatBytes(plan.disk.tableBytes) })} `}
          {plan.disk.overflowBytes > 0 && tx('Reads about {size} of the model from your SSD as needed.', { size: formatBytes(plan.disk.overflowBytes) })}
        </p>
      )}
      {!image && plan?.verdict === 'wont-load' && plan.reason !== 'context-over-max' && plan.shortByBytes != null && (
        <p className="text-xs text-danger-text">{tx('This won’t load as set: short by {size} of {pool}.', { size: formatBytes(plan.shortByBytes), pool: plan.reason === 'ram' ? 'RAM' : unified ? tx('unified memory') : 'VRAM' })}</p>
      )}
    </section>
  );
}
