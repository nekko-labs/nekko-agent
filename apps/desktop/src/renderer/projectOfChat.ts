import type { SessionSummary, TerminalInfo, WorkspaceFolder, WorkspaceIcon } from '@nekko-agent/shared';

/**
 * Which saved project a chat belongs to, for the avatar on its agent row
 * (spec/agents/project-avatars-on-agent-rows.md), and how that was worked out,
 * so the avatar's tip can say why.
 *
 * A chat's `workspaceId` settles it. Without one, the other things a chat
 * records about where it works are tried in turn: its supporting folders, the
 * PR it was stacked on, the repositories its sandbox clones, the source
 * checkout of a worktree it made, and last its parent chat's project.
 */
export type ProjectMatch = {
  project: Pick<WorkspaceFolder, 'id' | 'name' | 'repo' | 'projectKey'>;
  checkoutIcon?: WorkspaceIcon | null;
  canStart?: boolean;
  /** Plain words for the tip: "This chat works in it". */
  how: string;
};

type Chat = Pick<SessionSummary, 'id' | 'workspaceId' | 'supportingWorkspaceIds' | 'gitStackParent' | 'sandboxRepos' | 'sandbox' | 'gitWorktrees' | 'parentSessionId' | 'home' | 'chatProject'>;

/** A path compared without case or a trailing slash, with `/` for `\`. */
function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

export function projectOfChat(
  chat: Chat | null | undefined,
  projects: readonly WorkspaceFolder[],
  chats: readonly Chat[] = [],
  seen: Set<string> = new Set(),
): ProjectMatch | null {
  if (!chat || seen.has(chat.id)) return null;
  if (chat.home) return keptProject(chat.chatProject, false);
  seen.add(chat.id);
  const byId = (id: string | undefined) => (id ? projects.find((p) => p.id === id) : undefined);

  const primary = byId(chat.workspaceId);
  if (primary) return { project: primary, how: 'This chat works in it' };
  for (const id of chat.supportingWorkspaceIds ?? []) {
    const p = byId(id);
    if (p) return { project: p, how: 'This chat reads it as a supporting folder' };
  }
  const stacked = byId(chat.gitStackParent?.workspaceId);
  if (stacked) return { project: stacked, how: 'This chat continues a pull request from it' };

  const repos = [...(chat.sandboxRepos ?? []), ...(chat.sandbox?.sourceRepos ?? [])];
  for (const r of repos) {
    const p = projects.find((w) => w.repo && w.repo.provider === r.provider && w.repo.fullName.toLowerCase() === r.fullName.toLowerCase());
    if (p) return { project: p, how: `Its sandbox clones ${r.fullName}` };
  }
  for (const id of chat.sandbox?.sourceWorkspaceIds ?? []) {
    const p = byId(id);
    if (p) return { project: p, how: 'Its sandbox was made from it' };
  }

  for (const [id, wt] of Object.entries(chat.gitWorktrees ?? {})) {
    const p = byId(id) ?? projects.find((w) => samePath(w.path, wt.sourceRoot));
    if (p) return { project: p, how: `Its worktree branches from it (${wt.branch})` };
  }

  const parent = chat.parentSessionId ? chats.find((c) => c.id === chat.parentSessionId) : undefined;
  const inherited = projectOfChat(parent, projects, chats, seen);
  if (inherited) return { project: inherited.project, how: 'Its parent chat works in it' };
  return null;
}

/** Use the source identity as-is; remote rows cannot start a chat in a local path. */
export function keptProject(checkout: Chat['chatProject'], local: boolean): ProjectMatch | null {
  if (!checkout) return null;
  return {
    project: {
      id: local && checkout.workspaceId ? checkout.workspaceId : `checkout:${checkout.projectKey ?? checkout.name}`,
      name: checkout.name,
      projectKey: checkout.projectKey ?? undefined,
      repo: checkout.repo ?? undefined,
    },
    how: checkout.nested === false ? 'This chat works in it'
      : checkout.fromTitle ? 'Its title names this repository' : 'This chat ran commands in this repository',
    checkoutIcon: checkout.icon,
    canStart: local && !!checkout.workspaceId,
  };
}

/** A terminal's project: the folder it was opened in. */
export function projectOfTerminal(terminal: Pick<TerminalInfo, 'workspaceId'> | null | undefined, projects: readonly WorkspaceFolder[]): ProjectMatch | null {
  const p = terminal?.workspaceId ? projects.find((w) => w.id === terminal.workspaceId) : undefined;
  return p ? { project: p, how: 'This terminal was opened in it' } : null;
}

/** A stable small number from a project's name, to pick its pattern and colour. */
export function projectSeed(name: string): number {
  let hash = 0;
  for (const ch of name.toLowerCase()) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return hash;
}

/** The letter on an avatar with no icon: the name's first letter or digit, upper case. */
export function projectInitial(name: string): string {
  const m = /[\p{L}\p{N}]/u.exec(name);
  return m ? m[0].toLocaleUpperCase() : '?';
}

/** What the "Create the prompt" button puts in the new chat's composer. */
export function projectIconPrompt(project: Pick<WorkspaceFolder, 'name'>, iconFiles: readonly string[]): string {
  return [
    `Give the ${project.name} project an icon that Nekko Agent can show next to its chats.`,
    '',
    'Nekko Agent reads the first of these files that exists in the repo:',
    ...iconFiles.slice(0, 8).map((f) => `- ${f}`),
    '- (then the usual places: public/favicon.svg, app/icon.png, assets/images/icon.png and similar)',
    '',
    'If the project already has an icon or logo somewhere else, copy or export it to icon.svg (preferred) or icon.png at the repo root.',
    'If it has none, design a simple, original mark that reads at 16 px: one bold shape, at most two colours, square, no text other than an initial.',
    'Keep a PNG under 1 MB and an SVG under 256 KB, then commit the change following this repo\'s usual workflow.',
  ].join('\n');
}

/** The first places Nekko looks, for the prompt and the tip (the full list is `ICON_FILES` in crates/nekko-workspace/src/icon.rs). */
export const FIRST_ICON_FILES = ['icon.svg', 'icon.png', 'logo.svg', 'logo.png', '.github/icon.svg', '.github/icon.png', '.github/logo.svg', '.github/logo.png'] as const;
