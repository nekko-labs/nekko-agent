import { computerIdOf, type ComputerStatus, type SessionSummary } from '@nekko-agent/shared';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from './store.js';
import type { ChatPlace } from './syncedCopy.js';

/** Which computer a chat's files are on, when it isn't this one. */
function placeOf(sessionId: string, computers: readonly ComputerStatus[], sessions: readonly SessionSummary[]): ChatPlace {
  const computerId = computerIdOf(sessionId);
  if (computerId) {
    const computer = computers.find((c) => c.id === computerId);
    // One that isn't listed (yet) is still asked.
    return { name: computer?.name, online: computer ? computer.state === 'online' : undefined };
  }
  // A synced copy of a chat shows only while its computer is away.
  const home = sessions.find((s) => s.id === sessionId)?.home;
  return home ? { name: home.device, deviceId: home.deviceId, online: false } : {};
}

export const useChatPlace = (sessionId: string): ChatPlace => useStore(useShallow((s) => placeOf(sessionId, s.computers, s.sessions)));

export function placeOfChat(sessionId: string): ChatPlace {
  const { computers, sessions } = useStore.getState();
  return placeOf(sessionId, computers, sessions);
}

/** Whether a chat's files are on another computer: a connected computer's chat, or a synced copy of one. */
export const useAwayChat = (sessionId?: string | null): boolean =>
  useStore((s) => !!sessionId && (!!computerIdOf(sessionId) || !!s.sessions.find((c) => c.id === sessionId)?.home));
