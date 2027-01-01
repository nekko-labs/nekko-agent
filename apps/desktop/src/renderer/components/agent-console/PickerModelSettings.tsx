import { useCallback, useEffect, useRef, useState } from 'react';
import type { EngineLoadPreset, EngineStatus } from '@nekko-agent/shared';
import { tx } from '../../texts.js';
import { ENGINE_PROVIDER_ID } from '../engine/localModelShortcuts.js';
import { ModelSetup } from '../engine/ModelSetup.js';
import { EngineLoadDrawer } from '../engine/EngineLoadDrawer.js';

/** Load the actual library row only on demand. The picker catalog intentionally has
 * only a subset of the preset and must never be written back as a replacement. */
export default function PickerModelSettings({ id, close, changed }: {
  id: string; close: () => void; changed: () => void;
}) {
  const [library, setLibrary] = useState<{
    models: Awaited<ReturnType<typeof window.nekko.engineModels>>;
    status: EngineStatus;
  }>();
  const latestModels = useRef<NonNullable<typeof library>['models'] | undefined>(undefined);
  const writes = useRef(Promise.resolve());
  const failedDrawerChanges = useRef(new Map<string, EngineLoadPreset>());
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const refresh = useCallback(async () => {
    const revision = ++request.current;
    const before = latestModels.current;
    setFailed(false);
    try {
      const [models, status] = await Promise.all([window.nekko.engineModels(), window.nekko.engineStatus()]);
      if (revision === request.current) {
        // The read may have started before a save (for example, during an autoload refresh).
        const current = latestModels.current;
        const latest = current !== before ? models.map((row) => {
          const saved = current?.find((model) => model.id === row.id);
          const previous = before?.find((model) => model.id === row.id);
          return saved && saved.preset !== previous?.preset ? { ...row, preset: saved.preset } : row;
        }) : models;
        latestModels.current = latest;
        setLibrary({ models: latest, status });
      }
    } catch {
      if (revision === request.current) setFailed(true);
    }
  }, []);
  useEffect(() => { void refresh(); return () => { ++request.current; }; }, [refresh]);
  const savePreset = (modelId: string, patch: EngineLoadPreset, fromDrawer = false) => {
    const write = writes.current.then(async () => {
      const row = latestModels.current?.find((model) => model.id === modelId);
      if (!row) throw new Error('Model is no longer in the library.');
      // Read failures inside the queue, including writes that were still pending when this edit was queued.
      const failed = failedDrawerChanges.current.get(modelId);
      const changes = fromDrawer ? { ...failed, ...patch } : patch;
      const preset = { ...row.preset, ...changes };
      try {
        await window.nekko.engineSaveModelPreset(modelId, preset);
      } catch (error) {
        if (fromDrawer) failedDrawerChanges.current.set(modelId, changes);
        throw error;
      }
      if (failed) {
        // A successful Setup edit supersedes a failed drawer edit to the same field.
        // Use keys, not values: an explicit undefined clears a saved setting.
        for (const field of Object.keys(changes) as (keyof EngineLoadPreset)[]) delete failed[field];
        if (!Object.keys(failed).length) failedDrawerChanges.current.delete(modelId);
      }
      // The next edit must see this write even if the refreshed rows have not landed.
      latestModels.current = latestModels.current?.map((model) => model.id === modelId ? { ...model, preset } : model);
    });
    writes.current = write.catch(() => {});
    return write;
  };
  const model = library?.models.find((row) => row.id === id);
  if (failed || (library && !model)) return <div role="alert" className="flex items-center gap-2 text-sm">
    {tx("Couldn't list models.")}<button className="btn btn-ghost" onClick={refresh}>{tx('Retry')}</button>
  </div>;
  if (!model || !library) return <p role="status">{tx('Loading…')}</p>;
  const { models, status } = library;
  const updated = () => { changed(); void refresh(); };
  return <div className="grid min-w-0 gap-5" data-picker-settings>
    <ModelSetup variants={[model]} models={models} engines={status.engines ?? []} savePreset={savePreset} onChanged={updated} />
    <EngineLoadDrawer attached hideEngine providerId={ENGINE_PROVIDER_ID} model={model}
      loadedParams={status.resident.find((row) => row.id === id)?.params} memory={status.memory}
      airllmBackend={status.airllmInstall?.backend} initialSurface="advanced"
      autoloaded={status.settings.autoload?.includes(id)}
      onToggleAutoload={(on) => void window.nekko.engineSetAutoload(id, on).then(updated, () => setFailed(true))}
      savePreset={(modelId, patch) => savePreset(modelId, patch, true)} onDone={updated} onClose={close} />
  </div>;
}
