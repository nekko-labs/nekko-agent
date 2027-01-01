/*
 * Ways to open a chat's own pickers from outside its composer: the status bar
 * names the model and the folder, and a click opens the picker that changes
 * them. The chat whose id is in the event opens it; a chat that does not show
 * that picker ignores it.
 */

export const OPEN_MODEL_EVENT = 'nekko:open-model-picker';
export const OPEN_FOLDER_EVENT = 'nekko:open-folder-picker';
/** The folder picker, on its repository list. */
export const ADD_REPO_EVENT = 'nekko:environment-add-repo';
/** The chat reads itself again, as pulling it up past its end does (NekkoUnderPage.tsx). */
export const REFRESH_CHAT_EVENT = 'nekko:refresh-chat';

export function openModelPicker(sessionId: string) {
  window.dispatchEvent(new CustomEvent(OPEN_MODEL_EVENT, { detail: { sessionId } }));
}

export function openFolderPicker(sessionId: string) {
  window.dispatchEvent(new CustomEvent(OPEN_FOLDER_EVENT, { detail: { sessionId } }));
}

export function openRepoBrowser(sessionId: string) {
  window.dispatchEvent(new CustomEvent(ADD_REPO_EVENT, { detail: { sessionId } }));
}

export function refreshChat(sessionId: string) {
  window.dispatchEvent(new CustomEvent(REFRESH_CHAT_EVENT, { detail: { sessionId } }));
}
