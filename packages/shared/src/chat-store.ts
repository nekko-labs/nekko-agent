/*
 * A chat panel's data for one chat (#5069), and why a call failed (#5109).
 * The codes mirror `ChatCode` in crates/nekko-plugins/src/chat_store.rs.
 */

/** Every chat store failure code. A plugin branches on these; the message stays human text. */
export const CHAT_STORE_CODES = ['full', 'too_large', 'bad_key', 'not_installed', 'link', 'other'] as const;
export type ChatStoreCode = (typeof CHAT_STORE_CODES)[number];

export const isChatStoreCode = (code: unknown): code is ChatStoreCode =>
  typeof code === 'string' && (CHAT_STORE_CODES as readonly string[]).includes(code);

/**
 * A chat store call's outcome, as plain data. An error's own `code` does not
 * reliably survive the context bridge, so the preload returns this instead of throwing.
 */
export type ChatCallResult<T> = { ok: true; value: T } | { ok: false; error: string; code: ChatStoreCode | null };

/** An Error that carries a chat store code (`code` is set only when it is one). */
export function chatError(message: string, code: ChatStoreCode | null): Error {
  return Object.assign(new Error(message), code ? { code } : {});
}

/** Runs a chat store call and returns its outcome as plain data. */
export async function chatCallResult<T>(run: () => Promise<T>): Promise<ChatCallResult<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (e) {
    const code = (e as { code?: unknown } | null)?.code;
    return { ok: false, error: e instanceof Error ? e.message : String(e), code: isChatStoreCode(code) ? code : null };
  }
}
