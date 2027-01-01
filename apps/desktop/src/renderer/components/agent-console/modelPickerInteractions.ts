import type { ModelInfo, ProviderConfig } from '@nekko-agent/shared';
import { AUTO_MODEL_ID, isLocalProvider } from '@nekko-agent/shared';

// Kept out of ModelPicker.tsx so that file only exports components and Fast Refresh keeps working.
/** How long one provider's model list may take before it is shown as unreachable. */
export const MODEL_LIST_TIMEOUT_MS = 6000;

export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), ms);
    work.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

/**
 * Whether a picker lists this provider's models as Local: an on-device model
 * server, or a connected computer's Model Server. The latter is an
 * openai-compat provider on loopback, so its kind alone would file it under Cloud.
 */
export const servesLocalModels = (provider: Pick<ProviderConfig, 'kind' | 'computerId'>): boolean =>
  isLocalProvider(provider.kind) || !!provider.computerId;

/**
 * Whether the picker lists this provider at all. A connected computer's Model
 * Server is another machine's: when this machine runs its own Model Server
 * (any provider that is a local kind), the picker lists only the local one and
 * hides the other machine's models. A provider that is not another computer's
 * server is always listed.
 */
export const pickerListsProvider = (
  provider: Pick<ProviderConfig, 'kind' | 'computerId' | 'ownComputerId'>,
  hasLocal: boolean,
): boolean =>
  !provider.computerId || provider.ownComputerId === provider.computerId || !hasLocal;

/**
 * The models a picker lists for one provider. A draft a listed base runs with
 * is not a row of its own: the base's row shows the pairing, and the draft's
 * row would be a model that cannot be picked alone. A draft no listed base
 * claims keeps its row (with its own explanation), so nothing disappears.
 */
export const pickerModels = (
  models: readonly ModelInfo[],
  { local }: { local: boolean },
): ModelInfo[] => {
  if (!local) return [...models];
  const claimed = new Set(models.map((m) => m.config?.draftModelId).filter((id): id is string => !!id));
  return models.filter((m) => !claimed.has(m.id));
};

export const modelPickerKey = (providerId: string, modelId: string) => `${providerId}::${modelId}`;

export function matchesModelQuery(model: Pick<ModelInfo, 'id' | 'name' | 'details'>, query: string): boolean {
  const q = query.trim().toLowerCase();
  const path = typeof model.details?.path === 'string' ? model.details.path.toLowerCase() : '';
  return !q || model.name.toLowerCase().includes(q) || model.id.toLowerCase().includes(q) || path.includes(q);
}

export function filteredModelGroups(
  providers: ProviderConfig[],
  modelsOf: (providerId: string) => ModelInfo[],
  query: string,
): Array<{ provider: ProviderConfig; models: ModelInfo[] }> {
  return providers
    .map((provider) => ({ provider, models: modelsOf(provider.id).filter((model) => matchesModelQuery(model, query)) }))
    .filter((group) => group.models.length > 0);
}

/**
 * What a picker row shows for a model: a short name, and beneath it where the
 * model lives. A local model's id is often a path in itself
 * (`lmstudio/lmstudio-community/Qwen3-8B-GGUF/Qwen3-8B-Q4_K_M`), which reads
 * badly as a label, so when the server sent no friendlier name the last
 * segment is the name and the rest becomes the sub-line. The file path the
 * engine sends always wins as the sub-line.
 */
export function modelRowLabel(model: Pick<ModelInfo, 'id' | 'name' | 'details'>, local: boolean): { name: string; sub?: string } {
  const path = typeof model.details?.path === 'string' ? model.details.path : undefined;
  // Only a local server's ids are file layouts; a cloud id like `meta/llama`
  // keeps its name and its price line.
  const pathLike = local && /[\\/]/.test(model.name) && (model.name === model.id || model.name === path || /^(?:[A-Za-z]:[\\/]|[\\/])/.test(model.name));
  if (!pathLike) return { name: model.name, sub: path };
  const parts = model.name.split(/[\\/]/).filter(Boolean);
  const name = (parts.pop() ?? model.id).replace(/\.gguf$/i, '');
  return { name, sub: path ?? (parts.join('/') || undefined) };
}

/**
 * What a chat's model becomes once its provider's list is back. `listed` is
 * null when the call failed; a failed `models:list` also arrives as `[]`. A list
 * that cannot confirm a model only revokes it when the user did not just pick
 * it: they picked from a list a moment ago, so a rate limit is not evidence.
 */
export function reconcileModelAfterList(
  current: string | null,
  listed: readonly ModelInfo[] | null,
  picked: string | null,
): { modelId: string | null; unavailable: string | null } {
  if (!current || current === AUTO_MODEL_ID) return { modelId: current, unavailable: null };
  if (listed?.some((m) => m.id === current)) return { modelId: current, unavailable: null };
  if (!listed?.length && current === picked) return { modelId: current, unavailable: null };
  return { modelId: null, unavailable: current };
}

export function nextFavoriteModels(current: readonly string[] | undefined, key: string): string[] {
  const next = new Set(current ?? []);
  next.has(key) ? next.delete(key) : next.add(key);
  return [...next];
}

type PickerTarget = EventTarget & {
  closest?: (selector: string) => unknown;
};

type PickerRoot = {
  contains?: (target: never) => boolean;
};

export function shouldDismissModelPickerPointer(
  target: EventTarget | null,
  triggerRoot: PickerRoot | null,
  popupRoot: PickerRoot | null,
): boolean {
  const element = target as PickerTarget | null;
  if (element?.closest?.('[role=menu]') || element?.closest?.('[role=tooltip] [data-model-details]')) return false;
  if (target && triggerRoot?.contains?.(target as never)) return false;
  if (target && popupRoot?.contains?.(target as never)) return false;
  return true;
}

export function isModelPickerEscape(event: Pick<KeyboardEvent, 'key'>): boolean {
  return event.key === 'Escape';
}

