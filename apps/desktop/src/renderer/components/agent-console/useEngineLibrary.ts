import { useCallback, useEffect, useRef, useState } from 'react';
import type { EngineLoadPreset, EngineStatus } from '@nekko-agent/shared';

/**
 * This computer's library and engine, read on demand, with one queue for the
 * settings saved to it. The picker's own catalog holds only part of a model's
 * saved settings and must never be written back as a replacement.
 */
export function useEngineLibrary() {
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
  return { library, failed, refresh, savePreset };
}
