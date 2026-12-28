/** Workspace folders + codebase index types. */

import type { PrInfo } from './pr.js';

export interface WorkspaceFolder {
  id: string;
  name: string;
  path: string;
  addedAt: number;
  /**
   * Shell command run in each new chat worktree of this project before the
   * chat's first turn, e.g. `npm install`. Its output goes to the chat's Agent
   * commands terminal; a failure is reported to the chat rather than stopping it.
   */
  worktreeSetup?: string;
  /** Set when the folder is a clone of a connected git provider's repository (#2404). */
  repo?: WorkspaceRepo;
  /** Stable personal icon identity, when resolved by the daemon. */
  projectKey?: string;
}

/** Daemon-owned, profile-local project record. Grouping is not isolation or runtime authorization. */
export interface DependencyProject {
  id: string;
  name: string;
  boundary: 'group';
  reuse: 'private' | 'project';
  workspaceIds: string[];
}

export interface DependencyProjectSetup {
  profileId: string;
  projects: DependencyProject[];
  workspaces: Pick<WorkspaceFolder, 'id' | 'name' | 'path'>[];
  separateDomainUnavailable: string;
}

export interface CreateDependencyProject {
  profileId: string;
  name: string;
  boundary: 'group' | 'separateDomain';
  reuse: DependencyProject['reuse'];
  workspaceIds: string[];
  /** Exact saved paths shown for those IDs, in the same order. Refuse a stale selection. */
  workspacePaths: string[];
  confirmTrusted: boolean;
}

/** The git providers a chat's environment can add repositories from. */
export type RepoProvider = 'github' | 'gitlab';
export const REPO_PROVIDERS: RepoProvider[] = ['github', 'gitlab'];

/** The repository a saved folder was cloned from. */
export interface WorkspaceRepo {
  provider: RepoProvider;
  /** `owner/name` (GitLab: `group/sub/name`). */
  fullName: string;
  webUrl?: string;
}

/** A repository the connected account can reach (`repos:list`). */
export interface RemoteRepo {
  provider: RepoProvider;
  id: string;
  fullName: string;
  cloneUrl: string;
  webUrl: string;
  defaultBranch: string;
  private: boolean;
  description: string;
  updatedAt: string;
}

export interface RemoteRepoList {
  repos: RemoteRepo[];
  /** Every connected provider asked, with its error if listing failed. */
  providers: { kind: RepoProvider; error?: string }[];
}

/**
 * `repos:clone`: the saved folders and the one now holding the repository,
 * `reused` when it was already on this computer. With no copy here and no
 * repositories folder chosen yet, only `needsFolder` and `suggested` come back.
 */
export type RepoCloneResult =
  | { workspaces: WorkspaceFolder[]; folderId: string | null; path: string; reused?: boolean; needsFolder?: undefined; sandbox?: undefined }
  | { needsFolder: true; suggested: string; sandbox?: undefined }
  /** A sandbox chat: recorded for its sandbox, cloned there when it is set up (#2561). */
  | { sandbox: true; session: import('./chat.js').Session; needsFolder?: undefined };

/**
 * The comparable form of a folder path: no trailing separator, one kind of
 * separator, and case-folded where the filesystem ignores case (a Windows
 * drive path or a UNC share). `C:\code`, `c:\code\` and `C:/code` are one
 * folder; `/home/a` and `/home/A` stay two.
 */
export function folderPathKey(p: string): string {
  const raw = p.trim();
  const windows = /^[a-zA-Z]:([\\/]|$)/.test(raw) || /^\\\\/.test(raw);
  // A drive root keeps its separator: `C:` alone means "the current folder on C".
  const trimmed = windows && /^[a-zA-Z]:[\\/]*$/.test(raw) ? `${raw.slice(0, 2)}\\` : raw.replace(/(?<=.)[\\/]+$/, '');
  return windows ? trimmed.replace(/\//g, '\\').toLowerCase() : trimmed;
}

/** Whether two folder paths name the same folder. */
export function sameFolderPath(a: string, b: string): boolean {
  return folderPathKey(a) === folderPathKey(b);
}

/**
 * One entry per folder: later entries naming a folder already listed are
 * dropped, and `aliases` maps each dropped id to the one kept so references can
 * follow. Order is otherwise preserved.
 */
export function uniqueFolders<T extends { id: string; path: string }>(folders: T[]): { folders: T[]; aliases: Record<string, string> } {
  const seen = new Map<string, string>();
  const aliases: Record<string, string> = {};
  const out: T[] = [];
  for (const f of folders) {
    const key = folderPathKey(f.path);
    const kept = seen.get(key);
    if (kept) { if (kept !== f.id) aliases[f.id] = kept; continue; }
    seen.set(key, f.id);
    out.push(f);
  }
  return { folders: out, aliases };
}

/** One chat's isolated checkout, as Settings > Git management lists it. */
export interface ChatWorktreeInfo {
  /** The linked worktree's folder. */
  root: string;
  /** The repository's main checkout, which owns the worktree. */
  sourceRoot: string;
  /** The configured project the repository was found through, for grouping. */
  projectName?: string;
  branch?: string;
  /**
   * Made by a chat (under the repository's `nekko-worktrees` folder, or named by a chat's record).
   * False for worktrees made outside Nekko, such as an agent's own `git worktree add`; only chat-made
   * ones are ever removed automatically. Undefined from an older host, which listed only chat-made ones.
   */
  madeByChat?: boolean;
  /** Git has it locked (`git worktree lock`); removal is refused until it is unlocked. */
  locked?: boolean;
  lockedReason?: string;
  /** The chat that owns it, read from the chat's own record of its checkout (older folders were named after the chat's id). */
  sessionId: string;
  /** Undefined when the chat has been deleted. */
  sessionTitle?: string;
  /** True while the chat is mid-turn; removal is refused then. */
  running: boolean;
  /** Changed and untracked files; Git refuses to remove a dirty worktree. */
  dirtyCount: number;
  /** Commits on the branch that the main checkout's HEAD does not contain. */
  unmergedCount: number;
  /** Bytes on disk from the last Settings → Storage measurement, when it measured this one. */
  bytes?: number;
}

/**
 * The git position of a workspace folder, as the sidebar states it.
 *
 * Deliberately the handful of facts a card can show in one line rather than a
 * full status: which branch the work is on, whether it has uncommitted changes,
 * and how far it has drifted from its upstream. A folder that is not a
 * repository is a real answer (`repo: false`), not an error, because plenty of
 * workspaces are just folders.
 */
/** A project's own icon, found in its repo. */
export interface WorkspaceIcon {
  /** The picture as a data URL (PNG, JPEG, GIF, WebP or SVG). */
  dataUrl: string;
  /** Where it was found, relative to the project folder, e.g. `public/favicon.svg`. */
  file: string;
}

export interface GitStatus {
  workspaceId: string;
  /** False when the folder is not inside a git repository at all. */
  repo: boolean;
  /** Current branch, or undefined on a detached HEAD. */
  branch?: string;
  /** Short commit sha, which is all a detached HEAD has to identify itself. */
  head?: string;
  /** Number of files with uncommitted modifications (staged or not). */
  dirtyCount: number;
  /** Commits ahead of the tracking branch, when there is one. */
  ahead: number;
  /** Commits behind the tracking branch, when there is one. */
  behind: number;
  /**
   * Set when the folder is a *linked* worktree (`git worktree add`) rather than
   * the repository's main checkout, which is how two agents work one repo
   * without trampling each other. `name` is the worktree folder's name.
   */
  worktree?: { name: string; path: string };
  /**
   * The GitHub repository the folder's `origin` points at, so a reply's bare
   * `#123` can be drawn as that repo's PR. Absent for other hosts and no origin.
   */
  github?: { owner: string; repo: string };
  /**
   * The pull request for this branch, when `gh` can see one. This is the PR
   * the work is going into, which is a different thing from the PRs a chat
   * happens to have mentioned.
   */
  pr?: PrInfo;
  /** Epoch ms this was read, so the UI can age it out. */
  updatedAt: number;
}

export interface IndexedFile {
  path: string;
  /** Relative to its workspace root. */
  relPath: string;
  sizeBytes: number;
  language?: string;
  /** Code symbols discovered by the lightweight outline parser. */
  symbols: CodeSymbol[];
}

export interface CodeSymbol {
  name: string;
  kind: 'function' | 'class' | 'interface' | 'type' | 'const' | 'method' | 'export';
  line: number;
}

export interface IndexStatus {
  workspaceId: string;
  fileCount: number;
  symbolCount: number;
  /** 0..1 */
  progress: number;
  state: 'idle' | 'indexing' | 'ready' | 'error';
  updatedAt: number;
}

export interface SearchHit {
  path: string;
  relPath: string;
  line: number;
  text: string;
}

/** A project identified for a chat, retained so synced rows have the source identity. */
export interface ChatProject {
  name: string;
  workspaceId: string | null;
  icon: WorkspaceIcon | null;
  projectKey?: string | null;
  repo?: WorkspaceRepo | null;
  /** False for an ordinary saved folder; absent on older nested-checkout records. */
  nested?: boolean;
  /** Guessed from the chat's title, not seen in the commands it ran. */
  fromTitle?: boolean;
  /** A standalone repository heading in the opening request. */
  fromRequest?: boolean;
}

/** Only saved workspace IDs or local chats with a daemon-resolved nested checkout. */
export type ProjectIconPublishTarget = { kind: 'workspace' | 'chat'; id: string };

export interface ProjectIconPublishRequest {
  target: ProjectIconPublishTarget;
  projectKey: string;
  accountId: string;
}

export interface ProjectIconPublication {
  checkoutPath: string;
  file: 'icon.png';
}

export interface ProjectIconPublishPreview extends ProjectIconPublication {
  pngDataUrl: string;
  /** Empty when the preview can only be used for manual review. */
  confirmation: string;
  localWriteBlockedReason?: string;
}
