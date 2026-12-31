import React, { useRef } from 'react';
import type { ModelInfo } from '@nekko-agent/shared';
import { InfoIcon } from '../../icons.js';
import { tx } from '../../texts.js';
import { HoverTip } from '../HoverTip.js';

/** Read only the model's reported fields. In particular, an MoE's active count is not its parameter size. */
function Facts({ model }: { model: ModelInfo }) {
  const { details: d, config: c } = model;
  const path = d?.path || (/[\\/]/.test(model.id) ? model.id : undefined);
  const rows = [
    [tx('Parameters'), d?.parameterSize || d?.params || d?.parameter_size],
    [tx('Active parameters'), d?.activeParams || d?.activeParameters || d?.active_params],
    [tx('Context window'), model.contextLength?.toLocaleString()],
    [tx('Configured context'), c?.contextTokens?.toLocaleString()],
    [tx('Quantization'), d?.quantization || d?.quantization_level || d?.quant],
    [tx('GPU layers'), c?.gpuLayers],
    [tx('KV cache'), c?.kvCacheDtype],
    [tx('Parallel slots'), c?.parallelSlots],
    [tx('Draft model'), c?.draftModelId],
    [tx('Speculative decoding'), c?.speculative == null ? undefined : c.speculative ? tx('On') : tx('Off')],
    [tx('File path'), path],
    [tx('Model ID'), path !== model.id ? model.id : undefined],
  ] as const;
  return <span className="grid gap-2 font-sans text-xs" data-model-details>
    {rows.map(([label, value]) => value != null && value !== '' && <span key={label} className="flex flex-wrap justify-between gap-x-3 gap-y-1">
      <span className="text-ink-soft">{label}</span><span className="min-w-0 select-text wrap-anywhere tabular-nums text-ink">{value}</span>
    </span>)}
  </span>;
}

/** A sibling, not a button inside the option: inspecting a model must never pick it. */
export function LocalModelDetails({ model, name, children }: { model: ModelInfo; name: string; children: React.ReactElement }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [opened, setOpened] = React.useState(false);
  return <>
    {opened ? children : <HoverTip label={name} heading={name} side="right" content={<Facts model={model} />}>{children}</HoverTip>}
    <button type="button" className="hidden size-11 shrink-0 items-center justify-center rounded-md text-ink-soft touch:flex max-sm:flex"
      aria-label={tx('Model details: {name}', { name })} data-model-info onClick={() => { setOpened(true); dialog.current?.showModal(); }}>
      <InfoIcon className="size-4" />
    </button>
    <dialog ref={dialog} aria-label={name} onClose={() => setOpened(false)} onKeyDown={e => e.stopPropagation()}
      className="fixed inset-0 m-auto max-h-[85dvh] w-88 max-w-[94vw] overflow-auto rounded-2xl bg-surface p-4 text-ink shadow-(--shadow-float) backdrop:bg-black/45">
      {opened && <><div className="mb-3 flex items-center justify-between gap-2"><strong className="min-w-0 wrap-anywhere">{name}</strong>
        <button type="button" className="btn btn-ghost min-h-11" onClick={() => dialog.current?.close()}>{tx('Done')}</button></div>
        <Facts model={model} /></>}
    </dialog>
  </>;
}
