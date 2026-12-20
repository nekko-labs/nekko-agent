import type { AgentItems, DevTool, DevToolsUsage, RunnerImage, StorageUsage } from '@nekko-agent/shared';
import { formatBytes } from './storageFormat.js';

/** Where a suggestion's button takes the person on the Storage page. */
export type FindingTarget = 'docker' | 'outputs' | 'runners' | 'caches' | 'agent-items' | 'models';

/**
 * One suggestion from fixed rules over Storage's own measurements (#5402), no model.
 * `text` is shown on the page; `brief` is what a model may be told: sizes and kinds only, never paths or names.
 */
export interface Finding { id: string; bytes: number; text: string; brief: string; action: string; target: FindingTarget }

export interface FindingInputs {
  usage: StorageUsage | null;
  images: RunnerImage[];
  devTools: DevToolsUsage | null;
  /** `null` until the person has let the page look through chats. */
  agentItems: AgentItems | null;
}

const GB = 1e9;
/** Below these a suggestion isn't worth the person's attention. */
const MIN = { builds: 20 * GB, dockerUnused: 2 * GB, caches: 5 * GB, leftovers: 1 * GB, runners: 1 * GB, models: 20 * GB };
const WORKTREES_MIN = 5;
/** Free space under which models on this disk are worth a mention. */
const MODELS_TIGHT = 50 * GB;
/** This many Docker volumes sharing a prefix is a habit, not a one-off. */
const REPEAT_MIN = 3;

/** The prefix volumes share when a task makes one per run: `nekko-swift-livecard`, `nekko-swift-login-accounts` → `nekko-swift`. */
function volumeFamily(name: string): string | null {
  const parts = name.split(/[-_.]/).filter(Boolean);
  return parts.length >= 3 ? parts.slice(0, 2).join('-') : null;
}

export function storageFindings({ usage, images, devTools, agentItems }: FindingInputs): Finding[] {
  const out: Finding[] = [];
  const cat = (id: string) => usage?.categories.find((c) => c.id === id);

  const docker = devTools?.tools.find((t): t is Extract<DevTool, { id: 'docker' }> => t.id === 'docker');
  if (docker?.detail.canCompact) {
    const d = docker.detail;
    const frees = d.compactEstimate ?? 0;
    out.push({
      id: 'docker-compact', bytes: frees, target: 'docker', action: 'Compact Docker',
      text: `Docker's disk image takes ${formatBytes(d.diskImageBytes ?? 0)}${d.liveBytes !== null ? ` but holds ${formatBytes(d.liveBytes)}` : ''}. Compacting it frees${frees ? ` about ${formatBytes(frees)}` : ' the difference'} without removing anything inside Docker.`,
      brief: `Docker Desktop's disk image is ${formatBytes(d.diskImageBytes ?? 0)} while Docker holds ${d.liveBytes !== null ? formatBytes(d.liveBytes) : 'an unknown amount'}; compacting would free ${frees ? `about ${formatBytes(frees)}` : 'an unknown amount'}.`,
    });
  }
  if (docker?.detail.live) {
    const unused = Object.values(docker.detail.live).reduce((n, p) => n + (p?.reclaimable ?? 0), 0);
    if (unused >= MIN.dockerUnused) {
      out.push({
        id: 'docker-unused', bytes: unused, target: 'docker', action: 'Review Docker',
        text: `Docker keeps ${formatBytes(unused)} of images, containers, volumes or build cache that nothing uses.`,
        brief: `Docker reports ${formatBytes(unused)} reclaimable across images, stopped containers, unused volumes and build cache.`,
      });
    }
  }

  const worktrees = cat('worktrees');
  const builds = worktrees?.detail?.buildOutputBytes ?? 0;
  const count = worktrees?.detail?.count ?? 0;
  if (count >= WORKTREES_MIN && builds >= MIN.builds) {
    out.push({
      id: 'worktree-builds', bytes: builds, target: 'outputs', action: 'Review build output',
      text: `${count} agent worktrees each keep their own build (node_modules, target): ${formatBytes(builds)} in all. Cleaning build output keeps every checkout; the next build in one is slower.`,
      brief: `${count} agent worktrees hold ${formatBytes(builds)} of build output (node_modules and Rust target folders), one full build per worktree.`,
    });
  }

  if (agentItems) {
    const removable = agentItems.items.filter((i) => i.removable);
    const freed = removable.reduce((n, i) => n + i.bytes, 0);
    if (freed >= MIN.leftovers) {
      out.push({
        id: 'agent-leftovers', bytes: freed, target: 'agent-items', action: 'Review what agents left',
        text: `Agents left ${formatBytes(freed)} in ${removable.length === 1 ? 'one place' : `${removable.length} places`} outside Nekko's folder that nothing uses now.`,
        brief: `${removable.length} unused items agents made outside Nekko's folder (temp folders and Docker data) total ${formatBytes(freed)}.`,
      });
    }
    const families = new Map<string, { n: number; bytes: number; chats: Set<string> }>();
    for (const i of agentItems.items) {
      const fam = i.kind === 'volume' && i.created ? volumeFamily(i.name) : null;
      if (!fam) continue;
      const f = families.get(fam) ?? { n: 0, bytes: 0, chats: new Set<string>() };
      f.n += 1; f.bytes += i.bytes; i.chats.forEach((c) => f.chats.add(c.id));
      families.set(fam, f);
    }
    for (const [fam, f] of families) {
      if (f.n < REPEAT_MIN) continue;
      out.push({
        id: `volume-family:${fam}`, bytes: f.bytes, target: 'agent-items', action: 'See them',
        text: `Chats made ${f.n} Docker volumes named ${fam}-… (${formatBytes(f.bytes)}), one per task, and nothing removes them. Ask agents to reuse one, or remove them when a task is done.`,
        brief: `Across ${f.chats.size} chats, agents created ${f.n} Docker volumes sharing one naming pattern, one per task, totalling ${formatBytes(f.bytes)}; nothing removes them afterwards.`,
      });
    }
  } else {
    out.push({
      id: 'agent-look', bytes: 0, target: 'agent-items', action: 'Look through chats',
      text: "Agents may have left clones, temp folders or Docker data outside Nekko's folder. Looking through your chats' commands finds them.",
      brief: '',
    });
  }

  const caches = (devTools?.tools ?? []).filter((t): t is Exclude<DevTool, { id: 'docker' }> => t.id !== 'docker' && t.canClean);
  const cacheBytes = caches.reduce((n, t) => n + t.bytes, 0);
  if (cacheBytes >= MIN.caches) {
    const names = caches.filter((t) => t.bytes > 0).map((t) => t.id).join(', ');
    out.push({
      id: 'caches', bytes: cacheBytes, target: 'caches', action: 'Review caches',
      text: `Package caches (${names}) hold ${formatBytes(cacheBytes)}. They download again when a project needs them.`,
      brief: `Package manager caches (${names}) hold ${formatBytes(cacheBytes)}.`,
    });
  }

  const leftoverImages = images.filter((i) => !i.inUse);
  const imageBytes = leftoverImages.reduce((n, i) => n + i.bytes, 0);
  if (imageBytes >= MIN.runners) {
    out.push({
      id: 'runner-images', bytes: imageBytes, target: 'runners', action: 'Review images',
      text: `${leftoverImages.length === 1 ? 'One old CI runner image' : `${leftoverImages.length} old CI runner images`} that no runner uses ${leftoverImages.length === 1 ? 'takes' : 'take'} ${formatBytes(imageBytes)}.`,
      brief: `${leftoverImages.length} unused CI runner images take ${formatBytes(imageBytes)}.`,
    });
  }

  const models = cat('models');
  const modelsHere = Math.max(0, (models?.bytes ?? 0) - (models?.detail?.elsewhereBytes ?? 0));
  const free = usage?.disk?.free;
  if (free !== undefined && free < MODELS_TIGHT && modelsHere >= MIN.models) {
    out.push({
      id: 'models-disk', bytes: modelsHere, target: 'models', action: 'Open Models',
      text: `Models take ${formatBytes(modelsHere)} on a disk with ${formatBytes(free)} free. If another disk has room, Model Server settings can keep models there; nothing here removes them.`,
      brief: `Models take ${formatBytes(modelsHere)} on this disk, which has ${formatBytes(free)} free. Models are never removed by cleanup.`,
    });
  }

  // Largest first; the nudge to look through chats, which has no size, goes last.
  return out.sort((a, b) => b.bytes - a.bytes);
}

/** The audit prompt's part about suggestions: sizes and kinds only. */
export function findingsBrief(findings: Finding[]): string {
  const lines = findings.filter((f) => f.brief).map((f, i) => `${i + 1}. ${f.brief}`);
  return lines.length ? `Suggestions Nekko found with fixed rules, largest first:\n${lines.join('\n')}` : 'Nekko found no suggestions with its fixed rules.';
}
