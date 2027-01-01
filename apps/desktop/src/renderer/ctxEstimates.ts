import { create } from 'zustand';

/**
 * Each open chat's live context estimate, for the chat card and status bar.
 *
 * Its own store because it changes on every chat switch and every few seconds
 * of a reply, and only those two read it: in the app store each change ran
 * every subscriber in the window, inside the switch (#1998).
 */
export const useCtxEstimates = create<Record<string, number>>(() => ({}));

/** Publish a chat's estimate, or forget it with null once its pane closes. */
export function setSessionCtxEstimate(sessionId: string, tokens: number | null): void {
  const held = useCtxEstimates.getState();
  if (tokens != null) {
    if (held[sessionId] !== tokens) useCtxEstimates.setState({ [sessionId]: tokens });
    return;
  }
  if (!(sessionId in held)) return;
  const next = { ...held };
  delete next[sessionId];
  useCtxEstimates.setState(next, true);
}
