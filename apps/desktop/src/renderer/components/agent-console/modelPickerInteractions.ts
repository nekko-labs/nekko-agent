import type { ModelInfo, ProviderConfig } from '@nekko-agent/shared';
import { AUTO_MODEL_ID, computerIdOf, isLocalProvider } from '@nekko-agent/shared';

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


/** What is in memory, or on its way there, first; the rest keep their order. */
export function loadedFirst<T>(models: readonly T[], active: (model: T) => boolean): T[] {
  return [...models.filter(active), ...models.filter((m) => !active(m))];
}

/**
 * The order the picker lists its groups in: local ones, then cloud providers,
 * each in the order the person gave them, else this computer before connected
 * ones. A group that was never moved goes after the last moved one of its own
 * kind.
 */
export function orderPickerGroups<T extends { id: string; providers: readonly Pick<ProviderConfig, 'id' | 'kind' | 'computerId'>[] }>(groups: readonly T[], saved: readonly string[]): T[] {
  const rank = (g: T) => (!g.providers.some(servesLocalModels) ? 2 : g.providers.some((p) => p.computerId || computerIdOf(p.id)) ? 1 : 0);
  const natural = [...groups].sort((a, b) => rank(a) - rank(b));
  const placed = saved.map((id) => groups.find((g) => g.id === id)).filter((g): g is T => !!g);
  for (const g of natural) {
    if (placed.includes(g)) continue;
    let at = placed.length;
    while (at > 0 && rank(placed[at - 1]!) > rank(g)) at -= 1;
    placed.splice(at, 0, g);
  }
  return [...placed.filter((g) => rank(g) < 2), ...placed.filter((g) => rank(g) === 2)];
}

const ORDER_KEY = 'nekko.modelPicker.order';
const FOLDED_KEY = 'nekko.modelPicker.folded';
const DETAILS_KEY = 'nekko.modelPicker.details';

export type PickerPart = 'local' | 'cloud';

/** The parts of the list, Local and Cloud, this device keeps folded. Both are open until folded. */
export function readFoldedParts(): PickerPart[] {
  try {
    const raw = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? '[]');
    return (['local', 'cloud'] as const).filter((part) => Array.isArray(raw) && raw.includes(part));
  } catch { return []; }
}
export function saveFoldedParts(parts: readonly PickerPart[]): void {
  try { localStorage.setItem(FOLDED_KEY, JSON.stringify(parts)); } catch { /* storage may be unavailable */ }
}

/** The order this device's person gave the groups; empty until they move one. */
export function readGroupOrder(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(ORDER_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
}
export function saveGroupOrder(ids: readonly string[]): void {
  try { localStorage.setItem(ORDER_KEY, JSON.stringify(ids)); } catch { /* storage off: the order lasts until the app closes */ }
}

/** Whether the details stay open beside the list. On until someone turns it off. */
export function readAlwaysDetails(): boolean {
  try { return localStorage.getItem(DETAILS_KEY) !== 'off'; } catch { return true; }
}
export function saveAlwaysDetails(on: boolean): void {
  try { localStorage.setItem(DETAILS_KEY, on ? 'on' : 'off'); } catch { /* as above */ }
}
