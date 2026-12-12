import { CAPABILITY_RANK, modelCapability } from './fusion.js';
import { parseClaudeModel } from './model-capabilities.js';
import { AUTO_MODEL_ID, isChatModel } from './model-select.js';
import type { ModelInfo } from './models.js';

const CLAUDE = ['fable', 'opus', 'sonnet', 'haiku'];
const GEMINI = ['hydrogen', 'neon', 'carbon'];
const BROWSE_LIMIT = 4;

type Release = { family: number; version: number[]; variant: number; size?: number };

function cloudRelease(model: ModelInfo): Release | undefined {
  const leaf = model.id.toLowerCase().split('/').pop() ?? '';
  // Dotted (OpenRouter), dash versions (API), and Claude Code family aliases.
  const claude = parseClaudeModel(leaf.replace(/-(\d+)\.(\d+)/, '-$1-$2'));
  const family = CLAUDE.indexOf(claude?.family ?? leaf);
  if (family !== -1) {
    const snapshot = /[-@](\d{8})(?:$|[-:])/.exec(leaf);
    return {
      family, version: claude ? [claude.major, claude.minor] : [],
      variant: snapshot ? Number(snapshot[1]) : 1e8,
    };
  }
  const gemini = /^gemini[- ](?:(\d+(?:\.\d+)*)[- ])?(hydrogen|neon|carbon)\b/.exec(leaf)
    ?? /^gemini[- ](?:(\d+(?:\.\d+)*)[- ])?(hydrogen|neon|carbon)\b/i.exec(model.name);
  if (!gemini) return undefined;
  return { family: CLAUDE.length + GEMINI.indexOf(gemini[2].toLowerCase()), version: versionParts(gemini[1]), variant: /preview|experimental|\bexp\b/.test(leaf) ? 0 : 1 };
}

function versionParts(version?: string): number[] {
  return version ? version.split('.').map(Number) : [];
}

function compareVersion(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (b[i] ?? 0) - (a[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

function localRelease(model: ModelInfo): Release | undefined {
  // Check the actual file/name before its parent folders. Ollama puts size in
  // a tag (`qwen3.5:9b`); GGUF/MLX/MoE names put total parameters after the generation.
  const [leaf, ...folders] = model.id.split(/[\\/]/).reverse();
  const matches = [leaf, model.name, ...folders]
    .map((part) => /(?:^|[^\w]|_)qwen[- ]?(\d+(?:\.\d+)*)(?![\d.]|b\b)(?:[-_ :](?:vl[-_ ])?(\d+(?:\.\d+)?)b\b)?/i.exec(part))
    .filter((m) => m !== null);
  if (!matches.length) return undefined;
  const version = versionParts(matches[0][1]);
  const size = Number(matches.find((m) => m[2] && !compareVersion(version, versionParts(m[1])))?.[2] ?? 0);
  return { family: 0, version, size, variant: 0 };
}

function rankedCatalog(models: readonly ModelInfo[], local: boolean) {
  const rows = models.map((model) => {
    const chat = model.id !== AUTO_MODEL_ID && isChatModel(model);
    return { model, chat, tier: modelCapability(model).tier, release: chat ? (local ? localRelease(model) : cloudRelease(model)) : undefined };
  });
  const releases = rows.filter((r): r is typeof r & { release: Release } => !!r.release).sort((a, b) =>
    a.release.family - b.release.family || compareVersion(a.release.version, b.release.version)
    || (b.release.size ?? 0) - (a.release.size ?? 0) || b.release.variant - a.release.variant,
  );
  // One cloud model per named family. For local Qwen, show different sizes
  // from its newest installed generation rather than filling the list with quants.
  const seen = new Set<number>();
  const featured = new Set(releases.filter(({ release }) => {
    if (local && compareVersion(release.version, releases[0].release.version)) return false;
    const key = local ? (release.size ?? 0) : release.family;
    if (seen.has(key) || (local && seen.size >= BROWSE_LIMIT)) return false;
    seen.add(key);
    return true;
  }));
  const other = rows.filter((r) => !r.release).sort((a, b) =>
    Number(b.chat) - Number(a.chat) || (b.tier ? CAPABILITY_RANK[b.tier] : 0) - (a.tier ? CAPABILITY_RANK[a.tier] : 0),
  );
  return { featured: [...featured], other, older: releases.filter((r) => !featured.has(r)) };
}

/** Rank one provider catalog for browsing or initial suggestions. Filter for role/account eligibility first. */
export function rankProviderModels(models: readonly ModelInfo[], { local = false } = {}): ModelInfo[] {
  const { featured, other, older } = rankedCatalog(models, local);
  return [...featured, ...older, ...other].map(({ model }) => model);
}

/** Partition one account's catalog, preserving each original model object and id. */
export function curateProviderModels(
  models: readonly ModelInfo[],
  { local = false, keepIds }: { local?: boolean; keepIds?: ReadonlySet<string> } = {},
): { featured: ModelInfo[]; more: ModelInfo[] } {
  const { featured, other, older } = rankedCatalog(models, local);
  const visible = new Set<(typeof other)[number]>(featured);
  if (!featured.length || models.length <= BROWSE_LIMIT) {
    for (const row of other.slice(0, Math.max(0, BROWSE_LIMIT - featured.length))) visible.add(row);
  }
  const out = { featured: [] as ModelInfo[], more: [] as ModelInfo[] };
  for (const row of [...featured, ...older, ...other]) {
    (visible.has(row) || keepIds?.has(row.model.id) ? out.featured : out.more).push(row.model);
  }
  return out;
}

/** Default a role to current releases plus the user's picks; never replace a saved role list. */
export function suggestedFusionExclusions(
  pools: readonly { providerId: string; local?: boolean; models: readonly ModelInfo[] }[],
  favorites: readonly string[], recent: readonly string[],
): string[] {
  const pinned = new Set([...favorites, ...recent.slice(0, 5)]);
  return pools.flatMap(({ providerId, local, models }) => {
    const keepIds = new Set(models.filter(({ id }) => pinned.has(`${providerId}::${id}`)).map(({ id }) => id));
    return curateProviderModels(models, { local, keepIds }).more.map(({ id }) => `${providerId}::${id}`);
  });
}
