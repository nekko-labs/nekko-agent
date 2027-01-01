/**
 * The React key of a chat's window. Usually the chat's own id, so opening another
 * chat builds a new window. A blank chat moved to another computer becomes a new
 * chat there, but it is the same window to the person: it keeps the key it had,
 * so its message box, greeting and focus stay, and only the chat behind them changes.
 */
const kept = new Map<string, string>();

export const windowKey = (chatId: string): string => kept.get(chatId) ?? chatId;

/** `toId` takes over the window `fromId` is shown in. */
export function keepWindow(fromId: string, toId: string): void {
  const key = windowKey(fromId);
  // The chat it left is gone from that window, so opening that one again is a window of its own.
  kept.delete(fromId);
  kept.set(toId, key);
}
