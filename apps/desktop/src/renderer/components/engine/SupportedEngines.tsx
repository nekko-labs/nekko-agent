import { useEffect, useState } from 'react';
import type { CatalogModel, ChatEngineId, EngineOption, LocalModel } from '@nekko-agent/shared';
import { ManagedRow } from './Engines.js';
import { FoldSub } from './FoldSub.js';
import { measuredFor, measuredText } from './runOptionNumbers.js';

export function readsFormat(id: ChatEngineId, format: LocalModel['format'] = 'gguf'): boolean {
  if (format === 'gguf') return id === 'llama' || id === 'flyx' || id === 'bloomery';
  return id === (format === 'safetensors' ? 'airllm' : format);
}

type Props = {
  engines: EngineOption[];
  modelKey?: string | null;
  onChanged: () => void;
} & ({ model: LocalModel; repo?: never; selected?: ChatEngineId; saving: boolean; onSelect: (id: ChatEngineId) => void }
  | { repo: CatalogModel; model?: never; selected?: never; saving?: never; onSelect?: never });

export function SupportedEngines(props: Props) {
  const [open, setOpen] = useState(false);
  const selected = props.engines.find(e => e.id === props.selected);
  if (!props.engines.length) return null;
  return (
    <FoldSub className="mt-(--q-group)" title="Supported engines" meta={selected?.name}
      data-model-setup-engine onToggle={event => setOpen(event.currentTarget.open)}>
      {open && <EngineChoices {...props} />}
    </FoldSub>
  );
}

function EngineChoices({ engines, modelKey, model, repo, selected, saving, onSelect, onChanged }: Props) {
  // For an online model compare the smallest known build, not a guessed average of its files.
  const build = repo?.quants.filter(q => !q.companion).sort((a, b) => (a.sizeBytes || Infinity) - (b.sizeBytes || Infinity))[0];
  const format = model?.format ?? build?.format ?? 'gguf';
  const file = model?.path ?? build?.file;
  const quant = model?.quantization ?? build?.quant ?? build?.label ?? '';
  const sizeBytes = model?.sizeBytes ?? build?.sizeBytes;
  const source = model?.sourceRepo ?? repo?.id ?? '';
  const name = model?.name ?? repo?.name;
  const [estimate, setEstimate] = useState<number>();
  const [rates, setRates] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    if (format === 'gguf' && file && sizeBytes) {
      window.nekko.machineSpeedEstimates?.({ repo: source, name, builds: [{ file, quant, sizeBytes }] })
        .then(r => { if (live) setEstimate(r?.estimates[file]?.tokensPerSecond); }).catch(() => undefined);
    }
    if (modelKey) {
      Promise.all([window.nekko.engineRunOptions(modelKey), window.nekko.benchResults(false)])
        .then(([options, { feed, hardwareClass, speedScale }]) => {
          if (!live || !feed || !hardwareClass) return;
          const benchmarks: Record<string, string> = {};
          for (const option of options) {
            if (option.drafter !== 'none') continue;
            const rate = measuredFor(feed, option.id, hardwareClass, speedScale);
            if (rate && (rate.exact || rate.scale)) benchmarks[option.engine] = measuredText(rate).text + (rate.exact ? ' · benchmark' : ' · scaled');
          }
          setRates(benchmarks);
        }).catch(() => undefined);
    }
    return () => { live = false; };
  }, [modelKey, source, file, format, quant, sizeBytes, name]);

  return <>
    <p className="text-xs text-ink-soft">{model ? 'Choose what runs this file.' : 'Download a model file to choose its engine.'} Speeds are tokens per second without add-ons.{build && ' Comparing ' + build.label + '.'}</p>
    <ul className="mt-(--q-inline)">
      {engines.map(engine => {
        const { id, runtime, installed } = engine;
        const reason = engine.state !== 'usable' ? engine.reason || 'Not available on this machine'
          : !readsFormat(id, format) ? 'Cannot read ' + format.toUpperCase() + ' files'
            : !installed && !runtime ? 'No installer available' : undefined;
        const speed = rates[id] ?? (estimate && estimate > 0 ? '~' + Number(estimate.toPrecision(2)) + ' tok/s · file estimate' : 'No estimate yet');
        if (!reason && !installed && runtime) {
          return <ManagedRow key={id} runtime={runtime} builds={[]} open onChanged={onChanged} row={{
            id, name: engine.name, detail: speed, labels: [], installed: false, inUse: false,
            action: 'install', primary: false, disabled: false, removable: false,
          }} />;
        }
        return <li key={id} data-engine={id} aria-disabled={!!reason || undefined} className="quiet-row min-h-(--q-row) flex-wrap gap-2 px-2!">
          <div className="min-w-0 flex-1 basis-48">
            <span className={reason ? 'text-sm text-ink-faint' : 'text-sm font-medium'}>{engine.name}</span>
            <p className="text-xs text-ink-faint">{reason ?? speed}</p>
          </div>
          {!reason && (selected === id || !onSelect ? <span className="text-xs text-ink-soft">{selected === id ? 'Selected' : 'Installed'}</span>
            : <button type="button" className="btn btn-ghost text-xs" disabled={saving} aria-label={'Use ' + engine.name} onClick={() => onSelect(id)}>Use</button>)}
        </li>;
      })}
    </ul>
  </>;
}
