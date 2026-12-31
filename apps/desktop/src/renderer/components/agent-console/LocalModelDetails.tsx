import React, { useRef } from 'react';
import type { ModelInfo } from '@nekko-agent/shared';
import { InfoIcon, SlidersIcon } from '../../icons.js';
import { tx } from '../../texts.js';
import { HoverTip } from '../HoverTip.js';

const PickerModelSettings = React.lazy(() => import('./PickerModelSettings.js'));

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
export function LocalModelDetails({ model, name, onChanged, children }: {
  model: ModelInfo; name: string; onChanged?: () => void; children: React.ReactElement;
}) {
  const label = onChanged ? `${tx('Configure')}: ${name}` : tx('Model details: {name}', { name });
  const dialog = useRef<HTMLDialogElement>(null);
  const [opened, setOpened] = React.useState(false);
  return <>
    {opened ? children : <HoverTip label={name} heading={name} side="right" content={<Facts model={model} />}>{children}</HoverTip>}
    <button type="button" className={`${onChanged ? 'flex size-8 touch:size-11 max-sm:size-11' : 'hidden size-11 touch:flex max-sm:flex'} shrink-0 items-center justify-center rounded-md text-ink-soft transition-colors hover:bg-surface-2 hover:text-ink`}
      aria-label={label} title={label} aria-haspopup="dialog" data-configure-model={onChanged ? true : undefined}
      onClick={() => { setOpened(true); dialog.current?.showModal(); }}>
      {onChanged ? <SlidersIcon className="size-4" /> : <InfoIcon className="size-4" />}
    </button>
    <dialog ref={dialog} aria-label={label} onClose={() => setOpened(false)} onKeyDown={e => e.stopPropagation()}
      className={`fixed inset-0 m-auto max-h-[85dvh] ${onChanged ? 'w-xl' : 'w-88'} max-w-[94vw] overflow-auto rounded-2xl bg-surface p-5 text-ink shadow-(--shadow-float) backdrop:bg-black/45`}>
      {opened && <><div className="mb-3 flex items-center justify-between gap-2"><strong className="min-w-0 wrap-anywhere">{name}</strong>
        <button type="button" className="btn btn-ghost min-h-11" onClick={() => dialog.current?.close()}>{tx('Done')}</button></div>
        {onChanged ? <>
          <React.Suspense fallback={<p>{tx('Loading…')}</p>}>
            <PickerModelSettings id={model.id} close={() => dialog.current?.close()} changed={onChanged} />
          </React.Suspense>
          <details className="mt-5"><summary className="mb-2 cursor-pointer text-xs">{tx('Details')}</summary><Facts model={model} /></details>
        </> : <Facts model={model} />}</>}
    </dialog>
  </>;
}
