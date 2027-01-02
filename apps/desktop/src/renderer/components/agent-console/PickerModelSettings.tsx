import { useStore } from '../../store.js';
import { tx } from '../../texts.js';
import { ENGINE_PROVIDER_ID } from '../engine/localModelShortcuts.js';
import { ModelSetup } from '../engine/ModelSetup.js';
import { useEngineLibrary } from './useEngineLibrary.js';
import { EngineLoadDrawer } from '../engine/EngineLoadDrawer.js';

/** Load the actual library row only on demand. The picker catalog intentionally has
 * only a subset of the preset and must never be written back as a replacement. */
export default function PickerModelSettings({ id, close, changed }: {
  id: string; close: () => void; changed: () => void;
}) {
  const { library, failed, refresh, savePreset } = useEngineLibrary();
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
      onToggleAutoload={(on) => void window.nekko.engineSetAutoload(id, on).then(updated, (e: unknown) => useStore.getState().pushToast('error', e instanceof Error ? e.message : String(e)))}
      savePreset={(modelId, patch) => savePreset(modelId, patch, true)} onDone={updated} onClose={close} />
  </div>;
}
