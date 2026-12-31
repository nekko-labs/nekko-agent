import { useCallback, useEffect, useRef, useState } from 'react';
import type { EngineStatus } from '@nekko-agent/shared';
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
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const refresh = useCallback(async () => {
    const revision = ++request.current;
    setFailed(false);
    try {
      const [models, status] = await Promise.all([window.nekko.engineModels(), window.nekko.engineStatus()]);
      if (revision === request.current) setLibrary({ models, status });
    } catch {
      if (revision === request.current) setFailed(true);
    }
  }, []);
  useEffect(() => { void refresh(); return () => { ++request.current; }; }, [refresh]);
  const model = library?.models.find((row) => row.id === id);
  if (failed || (library && !model)) return <div role="alert" className="flex items-center gap-2 text-sm">
    {tx("Couldn't list models.")}<button className="btn btn-ghost" onClick={refresh}>{tx('Retry')}</button>
  </div>;
  if (!model || !library) return <p role="status">{tx('Loading…')}</p>;
  const { models, status } = library;
  const updated = () => { changed(); void refresh(); };
  return <div className="grid min-w-0 gap-5" data-picker-settings>
    <ModelSetup variants={[model]} models={models} engines={status.engines ?? []} onChanged={updated} />
    <EngineLoadDrawer attached hideEngine providerId={ENGINE_PROVIDER_ID} model={model}
      loadedParams={status.resident.find((row) => row.id === id)?.params} memory={status.memory}
      airllmBackend={status.airllmInstall?.backend} initialSurface="advanced"
      autoloaded={status.settings.autoload?.includes(id)}
      onToggleAutoload={(on) => void window.nekko.engineSetAutoload(id, on).then(updated, () => setFailed(true))}
      onDone={updated} onClose={close} />
  </div>;
}
