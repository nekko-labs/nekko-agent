import type { SessionSummary } from '@nekko-agent/shared';
import type { Workspace } from '../store.js';

/** Keep direct links for drawing the tree, and the whole family for the root card. */
export function sidebarSubagents(byId: ReadonlyMap<string, SessionSummary>) {
  const childrenOf = new Map<string, SessionSummary[]>();
  for (const s of byId.values()) {
    if (s.archivedAt || !s.parentSessionId || !byId.has(s.parentSessionId)) continue;
    const kids = childrenOf.get(s.parentSessionId) ?? [];
    kids.push(s);
    childrenOf.set(s.parentSessionId, kids);
  }
  for (const kids of childrenOf.values()) kids.sort((a, b) => a.createdAt - b.createdAt);

  // Walk only from roots (including missing-parent fallbacks). A broken cycle
  // has no root, so its chats stay reachable as cards and never recurse.
  const descendantsOf = new Map<string, SessionSummary[]>();
  const nestedIds = new Set<string>();
  for (const [id, kids] of childrenOf) {
    const root = byId.get(id)!;
    // An archived chat also owns any live children left by older versions.
    if (!root.archivedAt && root.parentSessionId && byId.has(root.parentSessionId)) continue;
    const family = [...kids];
    for (const child of family) {
      nestedIds.add(child.id);
      for (const next of childrenOf.get(child.id) ?? []) family.push(next);
    }
    descendantsOf.set(id, family);
  }
  return { childrenOf, descendantsOf, nestedIds };
}

/** Chats without a sidebar row remain available, even if open in a split pane. */
export function unopenedChats(sessions: SessionSummary[], workspaces: Workspace[], visibleChildIds: ReadonlySet<string> = new Set()): SessionSummary[] {
  // The sidebar renders workspace anchors, not every pane in their split tree.
  const anchorIds = new Set(workspaces.filter((w) => w.anchor.kind === 'chat').map((w) => w.anchor.refId));
  return sessions.filter((s) => !s.archivedAt && !anchorIds.has(s.id) && !visibleChildIds.has(s.id));

}

/** Opening a nested child changes its transcript, not its sidebar identity. */
export function sidebarWorkspaces(workspaces: Workspace[], visibleChildIds: ReadonlySet<string>): Workspace[] {
  return workspaces.filter((w) => w.anchor.kind !== 'chat' || !visibleChildIds.has(w.anchor.refId));
}

/** Every unarchived child keeps its row, independently of focus or activity. */
export function subagentRows<T extends { id: string }>(kids: T[]): T[] {
  return kids;
}
