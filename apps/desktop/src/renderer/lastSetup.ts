import { computerIdOf, type Session } from '@nekko-agent/shared';
import { createChat, createChatIn } from './newChatFolders.js';
import type { UiState } from './store.js';

const key = 'nekko.lastChatSetup.v1';
// Permissions, privacy and execution policy remain the host's new-chat defaults.
const reusable = ['providerId', 'modelId', 'effort', 'thinking', 'autoModel', 'autoQuality', 'autoProviderSwitch',
  'fusionPrimary', 'orchestrationMode', 'orchestrate', 'approachSkills', 'savedPromptIds', 'toolApproach',
  'disabledTools', 'disabledMcpServers', 'disabledConnectors', 'configurationsOpen'] as const;

function options(chat: Partial<Session>) {
  return Object.fromEntries(reusable.filter(k => chat[k] !== undefined).map(k => [k, chat[k]]));
}

export function rememberSetup(chat: Session) {
  if (chat.incognito || chat.syncOff || chat.parentSessionId || (chat.chatType && chat.chatType !== 'multimodal')) return;
  const computer = computerIdOf(chat.id);
  const folders = [chat.workspaceId, ...(chat.supportingWorkspaceIds ?? [])].filter(id => id && computerIdOf(id) === computer);
  try { localStorage.setItem(key, JSON.stringify({ computer, folders, choices: options(chat) })); } catch { /* storage unavailable */ }
}

function readSetup() {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (saved && (saved.computer === null || typeof saved.computer === 'string') && Array.isArray(saved.folders)
      && saved.folders.every((id: unknown) => typeof id === 'string' && computerIdOf(id) === saved.computer) && saved.choices) {
      return saved as { computer: string | null; folders: string[]; choices: Partial<Session> };
    }
  } catch { /* damaged or unavailable */ }
  return null;
}

/** Setup just chose where and how new chats start: the last chat's computer and choices no longer do. */
export function forgetSetup(): void {
  try { localStorage.removeItem(key); } catch { /* unavailable */ }
}

/** Only ordinary New chat inherits the destination. Explicit folder and local-only actions never do. */
export async function startWithSetup(state: UiState): Promise<Session> {
  const saved = readSetup();
  if (!saved) return createChat(state);
  const { computer, folders, choices } = saved;
  const api = window.nekko;
  let chat: Session;
  if (computer) {
    const host = state.computers.find(c => c.id === computer);
    if (!host?.read || !host.change || host.state !== 'online') return createChat(state);
    const catalog = state.computerCatalogs[computer] ?? await api.computerCatalog(computer);
    const [main, ...others] = folders.filter(id => catalog?.workspaces.some(w => w.id === id));
    chat = await api.createSessionOn(computer, main);
    if (others.length) chat = await api.setSessionSupportingWorkspaces(chat.id, others) ?? chat;
  } else {
    chat = await createChatIn(state, folders.filter(id => !state.settingsLoaded || state.settings?.workspaces?.some(w => w.id === id)));
  }
  if (chat.incognito || chat.syncOff || computerIdOf(chat.id) !== computer) return chat;
  const patch = options(choices);
  if (!Object.keys(patch).length) return chat;
  return await api.setSessionOptions(chat.id, patch, { chatOnly: true }).catch(() => null) ?? chat;
}
