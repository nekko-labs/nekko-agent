import { REPO_PROVIDERS, computerIdOf, sameFolderPath, type ConnectorConfig, type RemoteRepo, type RepoCloneResult, type Session, type SessionMeta, type WorkspaceFolder } from '@nekko-agent/shared';
import { LAST_FOLDER_KEY, useStore } from './store.js';

/**
 * Which folders a chat is wired into: one primary (the agent's working
 * directory) plus supporting folders that index search and memory also span.
 * Shared by the Context Inspector's Folders section and the composer's folder
 * picker so both follow the same rules.
 */
export interface FolderSelection {
  primary: string | undefined;
  supporting: string[];
}

type ChatFolders = Pick<SessionMeta, 'workspaceId' | 'supportingWorkspaceIds'> | null | undefined;

/** Make `id` primary; the old primary stays in the chat as supporting. */
export function withPrimary(session: ChatFolders, id: string): FolderSelection {
  return {
    primary: id,
    supporting: [
      ...(session?.workspaceId && session.workspaceId !== id ? [session.workspaceId] : []),
      ...(session?.supportingWorkspaceIds ?? []).filter((wid) => wid !== id),
    ],
  };
}

/** Clear the primary; like a switch, the old primary stays as supporting. */
export function withoutPrimary(session: ChatFolders): FolderSelection {
  return {
    primary: undefined,
    supporting: [...(session?.workspaceId ? [session.workspaceId] : []), ...(session?.supportingWorkspaceIds ?? [])],
  };
}

/** Wire `id` in: primary when the chat has none, otherwise supporting. */
export function withIncluded(session: ChatFolders, id: string): FolderSelection {
  const supporting = session?.supportingWorkspaceIds ?? [];
  if (!session?.workspaceId) return { primary: id, supporting: supporting.filter((wid) => wid !== id) };
  if (session.workspaceId === id || supporting.includes(id)) return { primary: session.workspaceId, supporting };
  return { primary: session.workspaceId, supporting: [...supporting, id] };
}

/** Unwire `id`; dropping the primary promotes the first supporting folder. */
export function withExcluded(session: ChatFolders, id: string): FolderSelection {
  const supporting = session?.supportingWorkspaceIds ?? [];
  if (session?.workspaceId === id) {
    const [primary, ...rest] = supporting;
    return { primary, supporting: rest };
  }
  return { primary: session?.workspaceId, supporting: supporting.filter((wid) => wid !== id) };
}

/**
 * Whether sending now should auto-file the chat under a detected project: only
 * its first prompt, and only while it has no folders at all. Clearing the
 * primary keeps it as supporting, so a cleared chat stays unfiled.
 */
export function shouldAutoFile(chat: Pick<Session, 'messages'> | null, folders: ChatFolders): boolean {
  try { if (localStorage.getItem(LAST_FOLDER_KEY) === 'null') return false; } catch { /* private mode */ }
  if (!chat || chat.messages.some((m) => m.role === 'user')) return false;
  return !folders?.workspaceId && !folders?.supportingWorkspaceIds?.length;
}

/**
 * Persist a selection. Both calls are needed: setting the primary drops it from
 * supporting but never demotes the old primary.
 */
export async function applyFolderSelection(sessionId: string, sel: FolderSelection): Promise<Session | null> {
  await window.nekko.setSessionWorkspace(sessionId, sel.primary);
  const updated = await window.nekko.setSessionSupportingWorkspaces(sessionId, sel.supporting);
  // The active project is one of this computer's folders; a chat's folders on another computer are not.
  if (updated && !computerIdOf(sessionId)) useStore.getState().setActiveProject(sel.primary ?? null);
  await useStore.getState().refreshSessions();
  return updated;
}

/**
 * After a folder or repository is added: when no repositories folder is chosen
 * yet and the added folder (or its parent) holds several repositories, offer
 * that folder once, in this chat. Best effort: never fails the add.
 */
export async function offerRepoFolder(sessionId: string, path: string): Promise<void> {
  const settings = useStore.getState().settings;
  if (settings?.repoCloneDir?.trim() || settings?.repoCloneDirOffered || useStore.getState().repoFolderOffer) return;
  try {
    const found = await window.nekko.suggestRepoFolder(path);
    if (found?.suggested) useStore.getState().setRepoFolderOffer({ sessionId, suggested: found.suggested });
  } catch { /* An older daemon without the channel: no offer. */ }
}

/** The offer answered (or dismissed): it is never made again. `dir` becomes the repositories folder. */
export async function answerRepoFolderOffer(dir: string | null): Promise<void> {
  useStore.getState().setRepoFolderOffer(null);
  await window.nekko.updateSettings(dir ? { repoCloneDir: dir, repoCloneDirOffered: true } : { repoCloneDirOffered: true });
  await useStore.getState().refreshSettings();
}

/**
 * Pick a folder and wire it into the chat. Returns the updated chat, or null
 * when the picker was cancelled. A folder already registered is reused.
 */
export async function addFolderToChat(
  sessionId: string,
  session: ChatFolders,
  mode: 'primary' | 'include',
): Promise<Session | null> {
  const path = await window.nekko.pickFolder();
  if (!path) return null;

  const folders = await window.nekko.addWorkspaceByPath(path);
  const folder = folders.find((w) => sameFolderPath(w.path, path));
  if (!folder) return null;
  await useStore.getState().refreshSettings();

  const updated = await applyFolderSelection(sessionId, mode === 'primary' ? withPrimary(session, folder.id) : withIncluded(session, folder.id));
  void offerRepoFolder(sessionId, folder.path);
  return updated;
}

/** A connected computer's catalog is read once per run: re-read it so a new folder there is listed. */
export async function refreshCatalog(computerId: string): Promise<void> {
  const catalog = await window.nekko.computerCatalog(computerId);
  if (catalog) useStore.setState((s) => ({ computerCatalogs: { ...s.computerCatalogs, [computerId]: catalog } }));
}

/** A connected computer's name, for a sentence about it. */
export const computerLabel = (computerId: string) => useStore.getState().computers?.find((c) => c.id === computerId)?.name ?? 'that computer';

/** `computerRead`, saying what to do when that computer's version (before decision 0204) still refuses the call. */
export async function readComputer(computerId: string, channel: Parameters<typeof window.nekko.computerRead>[1], args: unknown[]): Promise<unknown> {
  try { return await window.nekko.computerRead(computerId, channel, args); }
  catch (e) {
    if (!String(e).includes('channel-denied')) throw e;
    throw new Error(`Update Nekko Agent on ${computerLabel(computerId)} to add folders and repositories to its chats from here.`);
  }
}

/**
 * Add a folder by its path on another computer (`computerId`) and wire it into
 * the chat that runs there. The native picker only browses this computer, so the
 * path is typed; that computer's own gate decides whether it may be added.
 */
export async function addRemoteFolderToChat(sessionId: string, session: ChatFolders, computerId: string, path: string): Promise<Session | null> {
  // That computer saves the path as it is typed: `~` or a relative one would be a folder that isn't there.
  if (!/^(\/|\\\\|[a-z]:[\\/])/i.test(path)) throw new Error('Type the full path, such as /Users/me/project.');
  const added = await readComputer(computerId, 'workspace:addByPath', [path]);
  const raw = (Array.isArray(added) ? added as WorkspaceFolder[] : []).find((w) => sameFolderPath(w.path, path));
  if (!raw) throw new Error(`${path} could not be added on that computer.`);
  await refreshCatalog(computerId);
  return applyFolderSelection(sessionId, withIncluded(session, `@${computerId}:${raw.id}`));
}

/** Wire an already-known folder path (one the agent found) into the chat. */
export async function addFolderPathToChat(sessionId: string, session: ChatFolders, path: string): Promise<{ session: Session | null; folder: WorkspaceFolder | null }> {
  const folders = await window.nekko.addWorkspaceByPath(path);
  const folder = folders.find((w) => sameFolderPath(w.path, path)) ?? null;
  if (!folder) return { session: null, folder: null };
  await useStore.getState().refreshSettings();
  const updated = await applyFolderSelection(sessionId, withIncluded(session, folder.id));
  void offerRepoFolder(sessionId, folder.path);
  return { session: updated, folder };
}

/** Whether a GitHub or GitLab connector is connected, so repositories can be listed. */
export function hasRepoProvider(connectors: ConnectorConfig[] | undefined): boolean {
  return (connectors ?? []).some((c) => c.connected && (REPO_PROVIDERS as string[]).includes(c.kind));
}

/**
 * Clone a repository (or reuse its existing clone) and wire it into the chat:
 * primary when the chat has none, otherwise supporting.
 */
/** Where a sandbox chat's repository goes, as the add's confirmation names it. */
export const SANDBOX_REPO_PLACE = "this chat's sandbox, cloned there when it is set up";

/** No copy of the repository is here and no repositories folder is chosen yet. */
export class RepoFolderNeeded extends Error {
  constructor(public readonly suggested: string) {
    super('Choose where repositories sync first.');
  }
}

export async function addRepoToChat(
  sessionId: string,
  session: ChatFolders,
  repo: Pick<RemoteRepo, 'provider' | 'fullName' | 'cloneUrl' | 'webUrl'>,
): Promise<{ session: Session | null; path: string }> {
  const pick = { provider: repo.provider, fullName: repo.fullName, cloneUrl: repo.cloneUrl, webUrl: repo.webUrl };
  const computerId = computerIdOf(sessionId);
  if (computerId) {
    // That computer clones it, with its own account, onto its own drive.
    const there = await readComputer(computerId, 'repos:clone', [pick, { sessionId: sessionId.slice(computerId.length + 2) }]) as RepoCloneResult;
    if (there.needsFolder) throw new Error(`${repo.fullName} isn't on ${computerLabel(computerId)} yet. Choose its Repositories folder there first, in Settings > General.`);
    if (there.sandbox) return { session: await window.nekko.getSession(sessionId), path: SANDBOX_REPO_PLACE };
    await refreshCatalog(computerId);
    if (!there.folderId) return { session: null, path: there.path };
    return { session: await applyFolderSelection(sessionId, withIncluded(session, `@${computerId}:${there.folderId}`)), path: there.path };
  }
  const result = await window.nekko.cloneRepo(pick, { sessionId });
  if (result.needsFolder) throw new RepoFolderNeeded(result.suggested);
  if (result.sandbox) return { session: result.session, path: SANDBOX_REPO_PLACE };
  await useStore.getState().refreshSettings();
  // A copy found on this computer (not cloned) may sit among the user's other repositories.
  if (result.reused) void offerRepoFolder(sessionId, result.path);
  if (!result.folderId) return { session: null, path: result.path };
  return { session: await applyFolderSelection(sessionId, withIncluded(session, result.folderId)), path: result.path };
}
