import { describe, expect, it } from 'vitest';
import type { AgentItem, DevToolsUsage, StorageUsage } from '@nekko-agent/shared';
import { findingsBrief, storageFindings } from './storageFindings.js';
import { auditPrompt } from './StorageAudit.js';

const GB = 1e9;
const usage = (over: { free?: number; worktrees?: number; builds?: number; models?: number } = {}): StorageUsage => ({
  measuredAt: 0,
  measuring: false,
  disk: { total: 2e12, free: over.free ?? 300 * GB },
  worktreeBytes: {},
  categories: [
    { id: 'worktrees', bytes: 140 * GB, detail: { count: over.worktrees ?? 20, buildOutputBytes: over.builds ?? 120 * GB } },
    { id: 'models', bytes: over.models ?? 60 * GB, detail: { elsewhere: false } },
  ],
});
// This machine on 2026-12-20, before the cleanup.
const devTools: DevToolsUsage = { measuredAt: 0, tools: [
  { id: 'docker', bytes: 97.7 * GB, detail: { running: true, liveBytes: 12.8 * GB, diskImageBytes: 97.7 * GB, canCompact: true, compactEstimate: 84.9 * GB,
    live: { images: { bytes: 9.4 * GB, reclaimable: 9.3 * GB, count: 2 }, volumes: { bytes: 3.4 * GB, reclaimable: 3.4 * GB, count: 11 } } } },
  { id: 'uv', bytes: 7 * GB, path: 'C:/u', canClean: true },
  { id: 'npm', bytes: 4.3 * GB, path: 'C:/n', canClean: true },
  { id: 'pip', bytes: 9 * GB, path: 'C:/p', canClean: false },
] };
const volume = (name: string, bytes: number, chat: string): AgentItem => ({ kind: 'volume', name, bytes, created: true, inUse: false, reason: null, removable: true, chats: [{ id: chat, title: 'Swift tests', lastActive: 0 }] });
const agentItems = { dockerChecked: true, chatsRead: 206, measuredAt: 0, items: [
  volume('nekko-swift-livecard', 0.6 * GB, 's1'), volume('nekko-swift-login-accounts', 0.4 * GB, 's2'), volume('nekko-swift-usage', 0.3 * GB, 's3'),
  { kind: 'folder', name: 'C:\\Users\\me\\AppData\\Local\\Temp\\ios-next-up', bytes: 4.1 * GB, created: true, inUse: false, reason: null, removable: true, chats: [] },
  { kind: 'folder', name: 'C:\\code\\mine', bytes: 9 * GB, created: true, inUse: false, reason: null, removable: false, chats: [] },
] as AgentItem[] };

describe('storage suggestions (#5402)', () => {
  it("finds what filled this machine's disk, largest first", () => {
    const f = storageFindings({ usage: usage(), images: [], devTools, agentItems });
    expect(f.map((x) => x.id)).toEqual(['worktree-builds', 'docker-compact', 'docker-unused', 'caches', 'agent-leftovers', 'volume-family:nekko-swift']);
    expect(f[0].text).toBe('20 agent worktrees each keep their own build (node_modules, target): 120 GB in all. Cleaning build output keeps every checkout; the next build in one is slower.');
    expect(f[1].text).toContain("Docker's disk image takes 98 GB but holds 13 GB. Compacting it frees about 85 GB");
    // Only caches the tool can clean, and only folders that can be removed, count.
    expect(f.find((x) => x.id === 'caches')!.bytes).toBe(11.3 * GB);
    expect(f.find((x) => x.id === 'agent-leftovers')!.bytes).toBeCloseTo(5.4 * GB);
    expect(f.find((x) => x.id === 'volume-family:nekko-swift')!.text).toContain('Chats made 3 Docker volumes named nekko-swift-…');
  });

  it('asks to look through chats before it has, and stays quiet on a tidy machine', () => {
    const f = storageFindings({ usage: usage({ worktrees: 3, models: 0 }), images: [], devTools: null, agentItems: null });
    expect(f.map((x) => x.id)).toEqual(['agent-look']);
    const tidy = storageFindings({ usage: usage({ builds: 5 * GB }), images: [], devTools: { measuredAt: 0, tools: [] }, agentItems: { ...agentItems, items: [] } });
    expect(tidy).toEqual([]);
  });

  it('mentions models only on a tight disk, and never as something to remove', () => {
    const f = storageFindings({ usage: usage({ free: 14 * GB, builds: 0 }), images: [], devTools: null, agentItems: { ...agentItems, items: [] } });
    expect(f.map((x) => x.id)).toEqual(['models-disk']);
    expect(f[0].text).toContain('nothing here removes them');
  });

  it('tells a model sizes and kinds, never paths or names', () => {
    const f = storageFindings({ usage: usage(), images: [], devTools, agentItems });
    const prompt = auditPrompt(usage(), [], false, f);
    expect(prompt).toContain("Suggestions Nekko found with fixed rules, largest first:\n1. 20 agent worktrees hold 120 GB of build output");
    expect(prompt).toContain('Models are never removed.');
    for (const secret of ['ios-next-up', 'nekko-swift', 'Swift tests', 'C:\\', 'Temp']) expect(prompt).not.toContain(secret);
    expect(findingsBrief([])).toBe('Nekko found no suggestions with its fixed rules.');
  });
});
