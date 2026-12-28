import type { SessionSummary } from '@nekko-agent/shared';
import { sessionArtifacts, type ArtifactEntry } from './artifactsIndex.js';
import { isRemoteChat, readNewest } from './chatPages.js';
import { peekCachedSession } from './sessionCache.js';

/**
 * What Library worked out last time, kept while the app runs, so coming back
 * to it costs nothing when nothing changed: the files each chat made, and the
 * last whole list. Only paths and titles are kept, never a transcript.
 */

/** How long a look at the disk (designs folders, which files are still there) stands before the next one. */
export const DISK_LOOK_MS = 30_000;

type Workspace = { id: string; path: string };

/** Where a chat's relative links resolve: its checkout of the primary folder, else that folder. */
export function basePathOf(session: { workspaceId?: string; gitWorktrees?: Record<string, { path?: string }> }, workspaces: readonly Workspace[]): string | undefined {
  if (!session.workspaceId) return undefined;
  return session.gitWorktrees?.[session.workspaceId]?.path ?? workspaces.find((w) => w.id === session.workspaceId)?.path;
}

const byChat = new Map<string, { stamp: string; files: ArtifactEntry[] }>();

/**
 * The files one chat made. Its transcript is read only when the chat changed
 * since the last read, and never goes into the session cache: that holds a few
 * chats, and a pass over all of them would push out the ones open on Agents.
 * Null when it could not be read: nothing is kept, so it is asked for again.
 */
export async function chatFiles(summary: SessionSummary, workspaces: readonly Workspace[], owner?: { id: string; title: string }): Promise<ArtifactEntry[] | null> {
  const base = basePathOf(summary, workspaces);
  const stamp = JSON.stringify([summary.updatedAt, summary.title, base, owner?.id, owner?.title]);
  const held = byChat.get(summary.id);
  if (held?.stamp === stamp) return held.files;
  const cached = peekCachedSession(summary.id);
  const full = cached && cached.updatedAt >= summary.updatedAt ? cached
    : await (isRemoteChat(summary.id) ? readNewest(summary.id, cached ?? null) : window.nekko.getSession(summary.id)).catch(() => null);
  if (!full) return null;
  const files = sessionArtifacts(full, basePathOf(full, workspaces), owner);
  byChat.set(summary.id, { stamp, files });
  return files;
}

/** Forget chats that are no longer listed. */
export function keepChatFiles(ids: ReadonlySet<string>): void {
  for (const id of byChat.keys()) if (!ids.has(id)) byChat.delete(id);
}

/** Library's last list and when the disk was last looked at. Each part names what it was made from. */
export interface LibraryMemory {
  chats?: { key: string; entries: ArtifactEntry[] };
  folders?: { at: number; entries: ArtifactEntry[] };
  presence?: { paths: string; at: number; value: { checked: Set<string>; present: Set<string>; moved: Map<string, string> } };
}

let memory: { scope: string; value: LibraryMemory } = { scope: '', value: {} };

/** The memory for one profile and set of folders; another one starts empty. */
export function libraryMemory(scope: string): LibraryMemory {
  if (memory.scope !== scope) memory = { scope, value: {} };
  return memory.value;
}

/** How long to wait before looking at the disk again, given the last look. */
export const untilNextLook = (at: number | undefined, now = Date.now()): number => (at === undefined ? 0 : Math.max(0, at + DISK_LOOK_MS - now));

/** Tests only. */
export function __resetLibraryIndex(): void {
  byChat.clear();
  memory = { scope: '', value: {} };
}
