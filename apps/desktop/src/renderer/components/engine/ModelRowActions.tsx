import { useRef, useState } from 'react';
import { AUTO_MODEL_ID, MODEL_FOLDER_PROVIDERS, cannotLoadReason, modelModality, type AppSettings, type ComputerStatus, type LocalModel } from '@nekko-agent/shared';
import { CheckIcon, StarIcon, TrashIcon } from '../../icons.js';
import { useStore } from '../../store.js';
import { notifyModelsChanged } from '../../modelCatalog.js';
import { confirmDeletion } from '../DeleteConfirmation.js';
import { removeWithUndo } from '../../undoableRemoval.js';
import { companionKind } from './installedCompanions.js';
import { nextFavoriteModels } from '../agent-console/modelPickerInteractions.js';
import { saveComputerChoices, type ModelChoices } from '../../computerChoices.js';
import { tx, useTexts } from '../../texts.js';

function deletionPrompt(model: LocalModel, computer?: string) {
  const folder = model.format === 'mlx' || model.format === 'safetensors';
  if (model.managed !== false && !folder) return `Delete ${model.name} from ${computer ?? 'this computer'}? You’ll need to download or import it again to use it.`;
  const provider = model.folderProvider && MODEL_FOLDER_PROVIDERS[model.folderProvider]?.label;
  const source = model.managed !== false ? '' : provider ? `This model came from ${provider}. ` : 'This model may have been downloaded by another app. ';
  const effect = model.folderProvider === 'ollama'
    ? 'This removes the model from Ollama but keeps shared downloads.'
    : folder ? 'This deletes the model’s weights or cache links, not the folder or shared cache.'
      : 'This deletes the model file (including any numbered shards) or cache link.';
  const warning = model.managed === false && model.folderProvider !== 'ollama' ? ' Other apps may no longer be able to use it.' : '';
  return `Delete ${model.name}${computer ? ` from ${computer}` : ''}? ${source}${effect}${warning} Double-check this is the model you want to delete.\n\n${model.path}`;
}

/** A model whose files Nekko did not download, or a folder of weights: deleting it asks first, with its path. */
export function needsConfirmedPath(model: LocalModel): boolean {
  return model.managed === false || model.format === 'mlx' || model.format === 'safetensors';
}

export function chatDefaultEligible(model: LocalModel): boolean {
  const type = model.modality ?? modelModality(model);
  return !companionKind(model) && (type === 'chat' || type === 'vision') && !cannotLoadReason(model);
}

/**
 * One owner for the family list and the variant pane, including in-flight actions.
 * With `computer`, the models, favorites and default are that computer's.
 */
export function useModelRowActions(providerId: string, onChanged: () => void | Promise<void>, computer?: Pick<ComputerStatus, 'id' | 'name'>) {
  const choices = (): ModelChoices | null | undefined => {
    const s = useStore.getState();
    return computer ? s.computerChoices[computer.id] : s.settings;
  };
  const settings = useStore(s => computer ? s.computerChoices[computer.id] : s.settings);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try { await action(); }
    catch (error) { useStore.getState().pushToast('error', error instanceof Error ? error.message : String(error)); }
    finally { lock.current = false; setBusy(false); }
  };
  const save = async (patch: ModelChoices) => {
    if (computer) { await saveComputerChoices(computer.id, patch); return; }
    const next = await window.nekko.updateSettings(patch);
    useStore.setState({ settings: next });
  };
  const key = (m: LocalModel) => `${providerId}::${m.id}`;
  // Models on their way out: hidden from the lists until their Undo toast leaves (#2406).
  const [removing, setRemoving] = useState<ReadonlySet<string>>(() => new Set());
  const hide = (id: string, hidden: boolean) => setRemoving((prev) => {
    if (prev.has(id) === hidden) return prev;
    const next = new Set(prev);
    if (hidden) next.add(id); else next.delete(id);
    return next;
  });
  /** The deletion itself, then what pointed at the model: the favorites and the default. */
  const deleteModel = async (m: LocalModel, confirmedPath?: string) => {
    const result = computer
      ? await window.nekko.computerModels(computer.id, 'engine:deleteModel', [m.id, m.path]) as { ok: boolean; message: string }
      : await window.nekko.engineDeleteModel(m.id, confirmedPath);
    if (!result.ok) return result;
    if (!computer) notifyModelsChanged();
    await onChanged();
    const current = choices();
    const patch: ModelChoices = {};
    if (current?.favoriteModels?.includes(key(m))) patch.favoriteModels = current.favoriteModels.filter(favorite => favorite !== key(m));
    if (current?.defaultProviderId === providerId && current.defaultModelId === m.id) patch.defaultModelId = AUTO_MODEL_ID;
    if (Object.keys(patch).length) await save(patch);
    return result;
  };
  return {
    computer,
    busy,
    removing,
    ready: !!settings,
    isFavorite: (m: LocalModel) => settings?.favoriteModels?.includes(key(m)) ?? false,
    isDefault: (m: LocalModel) => settings?.defaultProviderId === providerId && settings.defaultModelId === m.id,
    favorite: (m: LocalModel) => run(() => save({ favoriteModels: nextFavoriteModels(choices()?.favoriteModels, key(m)) })),
    setDefault: (m: LocalModel) => run(() => save({ defaultProviderId: providerId, defaultModelId: m.id })),
    /** `ask`: confirm first even where Undo would do (the model picker's Delete). */
    remove: async (m: LocalModel, { ask = false }: { ask?: boolean } = {}) => {
      // Folders and files another app or the user owns still ask first, naming the path.
      // On another computer it always asks, naming the computer: nobody is there to notice.
      if (ask || computer || needsConfirmedPath(m)) {
        return run(async () => {
          if (!await confirmDeletion(deletionPrompt(m, computer?.name), { required: true })) return;
          const result = await deleteModel(m, m.path);
          useStore.getState().pushToast(result.ok ? 'success' : 'error', result.message);
        });
      }
      // A model Nekko downloaded: gone from the list at once, deleted once its Undo toast leaves.
      if (removing.has(m.id)) return;
      removeWithUndo({
        message: tx('Deleted {name} from this computer.', { name: m.name }),
        hide: (hidden) => hide(m.id, hidden),
        commit: async () => {
          const result = await deleteModel(m);
          if (!result.ok) return result.message;
          // The refreshed list no longer has it; nothing left to hide.
          hide(m.id, false);
        },
      });
    },
  };
}
export type ModelRowControl = ReturnType<typeof useModelRowActions>;

const button = 'btn btn-ghost h-8 min-h-8! w-8 shrink-0 p-0! touch:h-11 touch:min-h-11! touch:w-11';

export function ModelRowActions({ model, label = model.name, actions }: { model: LocalModel; label?: string; actions: ModelRowControl }) {
  useTexts();
  const starred = actions.isFavorite(model);
  const isDefault = actions.isDefault(model);
  return <div className="flex shrink-0 flex-wrap items-center gap-0.5" aria-label={tx('Actions for {name}', { name: label })} role="group">
    {!companionKind(model) && <button type="button" className={`${button} ${starred ? 'text-accent' : 'text-ink-faint'}`} aria-pressed={starred} aria-label={tx('Favorite {name}', { name: label })} title={starred ? tx('Remove from favorites') : tx('Add to favorites')} disabled={actions.busy || !actions.ready} onClick={() => void actions.favorite(model)}>
      <StarIcon className="h-4 w-4" filled={starred} />
    </button>}
    {chatDefaultEligible(model) && <button type="button" className={`${button} ${isDefault ? 'text-accent' : 'text-ink-faint'}`} aria-pressed={isDefault} aria-label={tx('Set {name} as default', { name: label })} title={isDefault ? tx('Default for new chats') : tx('Set as default for new chats')} disabled={actions.busy || !actions.ready} onClick={() => { if (!isDefault) void actions.setDefault(model); }}>
      <CheckIcon className="h-4 w-4" />
    </button>}
    {model.path && <button type="button" className={`${button} text-ink-faint hover:text-danger-text`} aria-label={tx('Delete {name}', { name: label })} title={actions.computer ? tx('Delete from {computer}', { computer: actions.computer.name }) : tx('Delete from this computer')} disabled={actions.busy} onClick={() => void actions.remove(model)}>
      <TrashIcon className="h-4 w-4" />
    </button>}
  </div>;
}
