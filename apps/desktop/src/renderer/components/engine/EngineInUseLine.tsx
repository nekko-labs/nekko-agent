import { useState } from 'react';
import type { ChatEngineId, EngineMemory, EngineOption } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { formatBytes } from '../runtimes/verdict.js';
import { tx, useTexts, msg } from '../../texts.js';

const LABELS = { fastest: msg('Fastest here'), stable: msg('Most stable') } as const;
const MEMORY = { vram: msg('GPU memory'), unified: msg('unified memory'), ram: msg('memory') } as const;

/** The installed chat engines a model can be put on from the library (AirLLM loads by format, never by choice). */
export function pickableEngines(engines: EngineOption[]): EngineOption[] {
  return engines.filter((e) => e.state === 'usable' && e.installed && e.id !== 'airllm');
}

/** The fastest engine this machine can run that is not installed yet, when the one in use is not it. */
export function fasterEngine(engines: EngineOption[]): EngineOption | undefined {
  const using = engines.find((e) => e.inUse);
  if (!using || using.labels?.includes('fastest')) return undefined;
  return engines.find((e) => e.state === 'usable' && !e.installed && e.runtime && e.labels?.includes('fastest'));
}

/**
 * The line above the library: which engine the models below load on, changed
 * right here, and how much memory it has to hold them. Installing an engine
 * stays in the Engines block; a faster one this machine lacks is one link there.
 */
export function EngineInUseLine({ engines, memory, onChanged }: { engines: EngineOption[]; memory?: EngineMemory; onChanged: () => void }) {
  useTexts();
  const pushToast = useStore((s) => s.pushToast);
  const openSection = useStore((s) => s.openModelsSection);
  const [saving, setSaving] = useState(false);
  const using = engines.find((e) => e.inUse);
  if (!using) return null;
  const choices = pickableEngines(engines);
  const faster = fasterEngine(engines);
  const pick = async (id: ChatEngineId) => {
    if (id === using.id || saving) return;
    setSaving(true);
    try {
      await window.nekko.engineSettingsSave({ chatEngine: id });
      pushToast('info', tx('Models now load on {engine}.', { engine: engines.find((e) => e.id === id)?.name ?? id }));
    } catch (e) {
      pushToast('error', (e as Error).message || tx("Couldn't change the engine."));
    } finally {
      setSaving(false);
      onChanged();
    }
  };
  return (
    <div className="flex min-h-(--q-row) flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-soft" data-engine-line>
      <span>{tx('Runs on')}</span>
      {choices.length > 1 ? (
        <select className="models-inline-select models-inline-select-strong -ml-2" aria-label={tx('Engine in use')} value={using.id} disabled={saving}
          onChange={(e) => void pick(e.target.value as ChatEngineId)} data-engine-line-picker>
          {choices.map((e) => <option key={e.id} value={e.id}>{e.name}{e.version ? ` ${e.version}` : ''}</option>)}
        </select>
      ) : (
        <span className="font-medium text-ink">{using.name}{using.version ? ` ${using.version}` : ''}</span>
      )}
      {using.labels?.map((l) => <span key={l} className="text-info-text">{tx(LABELS[l])}</span>)}
      {faster && (
        <button type="button" className="text-info-text underline-offset-2 hover:underline" onClick={() => openSection('engines')} data-engine-line-faster>
          {tx('{engine} is faster here', { engine: faster.name })}
        </button>
      )}
      {memory && memory.budgetBytes > 0 && <span className="ml-auto text-ink-faint">{formatBytes(memory.budgetBytes)} {tx(MEMORY[memory.kind])}</span>}
    </div>
  );
}
