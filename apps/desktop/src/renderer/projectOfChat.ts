import { parsePrUrl, type ChatProject } from '@nekko-agent/shared';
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
      : checkout.fromRequest ? 'Its opening request names this repository'
      : checkout.fromTitle ? 'Its title names this repository' : 'This chat ran commands in this repository',
    checkoutIcon: checkout.icon,
    canStart: local && !!checkout.workspaceId,
  };
}

const normalize = (s: string) => s.trim().toLowerCase().replace(/[-_\s]+/g, ' ');
export const isContainer = (name: string) => /^(code|projects|repos|repositories|workspaces)$/i.test(name.trim());

export function repositoryBadge(p?: ChatProject | null): p is ChatProject {
  return !!p && !isContainer(p.name) && (p.nested !== false || !!p.repo || !!p.projectKey?.startsWith('repo:'));
}

// A synced chat cannot ask this machine's daemon to resolve its paths. Index
// retained repository identities once per list, never by local workspace id.
const history = new WeakMap<readonly SessionSummary[], Map<string, Map<string, ChatProject>>>();
function repositories(sessions: readonly SessionSummary[], device: string) {
  let index = history.get(sessions);
  if (!index) {
    index = new Map();
    for (const { home, chatProject: p, incognito } of sessions) {
      if (!home?.deviceId || incognito || !repositoryBadge(p) || !p.projectKey?.startsWith('repo:')) continue;
      let repos = index.get(home.deviceId);
      if (!repos) index.set(home.deviceId, repos = new Map());
      if (!repos.has(p.projectKey) || (!repos.get(p.projectKey)?.icon && p.icon)) repos.set(p.projectKey, p);
    }
    history.set(sessions, index);
  }
  return index.get(device);
}

/** Display only. No path, workspace action, or inferred identity is written back. */
export function syncedRepository(chat: SessionSummary, sessions: readonly SessionSummary[]): ChatProject | undefined {
  if (!chat.home?.deviceId || chat.incognito) return;
  const retained = chat.chatProject;
  if (repositoryBadge(retained) && retained.nested !== false && retained.fromRequest) return;
  const repos = repositories(sessions, chat.home.deviceId);
  if (!repos) return;
  const heading = normalize(chat.firstUserText?.trimStart().split('\n', 1)[0].trim().replace(/:$/, '') ?? '');
  if (heading.length >= 3) {
    const named = [...repos.values()].filter(p => normalize(p.name) === heading);
    if (named.length === 1) return named[0] === retained ? undefined : named[0];
  }
  if (repositoryBadge(retained) && retained.nested !== false) return;
  // PRs identify an owner as well as a name. Never guess between repositories.
  const keys = new Set<string>();
  for (const url of chat.prUrls ?? []) {
    const pr = parsePrUrl(url);
    if (pr) keys.add(('repo:github:' + pr.owner + '/' + pr.repo).toLowerCase());
  }
  if (keys.size === 1) return repos.get([...keys][0]);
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
