import type { Session, SessionMeta } from '@nekko-agent/shared';
import type { UiState } from './store.js';

/** What deciding a new chat's folders needs from the store. */
export type FolderState = Pick<UiState, 'settings' | 'settingsLoaded' | 'activeProjectId'> & Partial<Pick<UiState, 'refreshSettings'>>;

/** Whether `id` is a folder saved on this computer. Until the settings load nothing can be ruled out. */
function isKnown(state: FolderState, id: string | null | undefined): id is string {
  if (!id) return false;
  return !state.settingsLoaded || !!state.settings?.workspaces?.some((w) => w.id === id);
}

/** The starred folders and repositories that are still saved here, in their saved order. */
function starred(state: FolderState): string[] {
  const saved = state.settings?.workspaces ?? [];
  return (state.settings?.defaultWorkspaceIds ?? []).filter((id, i, all) => all.indexOf(id) === i && saved.some((w) => w.id === id));
}

/**
 * The folders a new chat starts with, main folder first (#5848): the one asked
 * for (a repository's own +), alone; otherwise every starred folder and
 * repository; with none starred, the last folder used. A folder this computer
 * no longer has is left out, so an empty list (a chat with no folder) is always
 * a valid answer.
 */
export function newChatFolders(state: FolderState, wanted?: string | null): string[] {
  if (isKnown(state, wanted)) return [wanted];
  const defaults = starred(state);
  if (defaults.length) return defaults;
  return isKnown(state, state.activeProjectId) ? [state.activeProjectId] : [];
}

/** The folders of a chat being copied; when none of them are on this computer, a new chat's own. */
export function foldersLike(state: FolderState, chat: Pick<SessionMeta, 'workspaceId' | 'supportingWorkspaceIds'> | null | undefined): string[] {
  const theirs = [chat?.workspaceId, ...(chat?.supportingWorkspaceIds ?? [])].filter((id): id is string => !!id);
  const here = theirs.filter((id) => isKnown(state, id));
  return theirs.length && !here.length ? newChatFolders(state) : here;
}

/** A terminal's folder: the one asked for, else the last one used, if this computer still has it. */
export function terminalFolder(state: FolderState, wanted?: string | null): string | undefined {
  return [wanted, state.activeProjectId].find((id): id is string => isKnown(state, id));
}

const isMissingFolder = (e: unknown) => /workspace not found/i.test(e instanceof Error ? e.message : String(e));

/**
 * Create a chat on this computer with `folders` connected, the first as its
 * main folder. A missing folder never stops the chat: when the daemon no longer
 * has one, the chat is made without it, and folders are added from there.
 */
export async function createChatIn(state: FolderState, folders: string[]): Promise<Session> {
  const [main, ...supporting] = folders;
  let made: Session;
  try {
    made = await window.nekko.createSession(main);
  } catch (e) {
    if (!main || !isMissingFolder(e)) throw e;
    // The folder list held here is out of date: read it again for next time.
    void state.refreshSettings?.().catch(() => {});
    return createChatIn(state, supporting);
  }
  if (!supporting.length) return made;
  try {
    return (await window.nekko.setSessionSupportingWorkspaces(made.id, supporting)) ?? made;
  } catch {
    return made;
  }
}

/** Create a chat on this computer with the folders a new chat starts with. */
export function createChat(state: FolderState, wanted?: string | null): Promise<Session> {
  return createChatIn(state, newChatFolders(state, wanted));
}
