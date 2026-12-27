import { computerIdOf, type Session, type ToolResult } from '@nekko-agent/shared';

/**
 * A chat on another computer, a page at a time (#3439): its newest messages when it opens, older
 * ones as the reader scrolls up. `omittedMessages` counts the older ones not held here, so a held
 * chat is always one unbroken run of messages ending at the newest.
 */

/** Older messages asked for at a time. A page also stops at 1 MB over there. */
export const EARLIER_PAGE = 100;
/** The most messages read to join a re-read to what is held; past it the chat starts again from its newest page. */
const REJOIN_MAX = 300;

export const isRemoteChat = (id: string): boolean => computerIdOf(id) !== null;

const omitted = (s: Session): number => s.omittedMessages ?? 0;

/**
 * `next`, a newer copy of the chat `held`, with the older messages `held` has and `next` left out.
 * They are kept only when the two meet: `next`'s first message at the same place in both.
 */
export function keepEarlier(held: Session | null, next: Session): Session {
  if (!held || held.id !== next.id || next.savedCopy || !omitted(next)) return next;
  const pages = next.earlierPages ?? held.earlierPages;
  const at = omitted(next) - omitted(held);
  const joined = at > 0 && !!next.messages.length && held.messages[at]?.id === next.messages[0].id;
  if (!joined) return pages === next.earlierPages ? next : { ...next, earlierPages: pages };
  const { omittedMessages: _left, ...rest } = next;
  return {
    ...rest, messages: [...held.messages.slice(0, at), ...next.messages],
    ...(omitted(held) ? { omittedMessages: omitted(held) } : {}), ...(pages ? { earlierPages: pages } : {}),
  };
}

/** `chat` with a page older than its first message, `before`, put in front. Unchanged when it no longer starts there. */
export function withEarlier(chat: Session, page: Session | null, before: string): Session {
  if (!page || chat.messages[0]?.id !== before) return chat;
  const { omittedMessages: _left, ...rest } = chat;
  return { ...rest, messages: [...page.messages, ...chat.messages], ...(omitted(page) ? { omittedMessages: omitted(page) } : {}) };
}

/** The chat's newest page, joined to `held`. A reply longer than a page is read back until the two meet. */
export async function readNewest(id: string, held: Session | null): Promise<Session | null> {
  let chat = await window.nekko.getSessionPage(id);
  if (!chat?.earlierPages || !held) return chat;
  const known = new Set(held.messages.map((m) => m.id));
  while (omitted(chat) && chat.messages.length && chat.messages.length < REJOIN_MAX && !known.has(chat.messages[0].id)) {
    const before = chat.messages[0].id;
    // The chat was edited meanwhile: the newest page stands on its own.
    const page = await window.nekko.getSessionPage(id, before, EARLIER_PAGE).catch(() => null);
    if (!page?.messages.length) break;
    chat = withEarlier(chat, page, before);
  }
  return keepEarlier(held, chat);
}

/** The error of a page asked for before a message the chat no longer has (`MESSAGE_GONE`, phone.rs). */
export const messageGone = (e: unknown): boolean => (e instanceof Error ? e.message : String(e)).includes('message-gone');

/** Whether a tool's output arrived cut, and can be read in full from the computer it is on. */
export const isCut = (result: ToolResult | undefined): boolean => !!result?.truncated;

/** The whole of a tool's output that arrived cut, in parts; null when the chat no longer has it. */
export async function wholeOutput(chatId: string, messageId: string): Promise<string | null> {
  let text = '';
  for (let offset = 0; ;) {
    const part = await window.nekko.readToolOutput(chatId, messageId, offset);
    if (!part) return null;
    text += part.text;
    // Nothing further on: done, or the output shrank under us.
    if (part.next >= part.total || part.next <= offset) return text;
    offset = part.next;
  }
}

/** Bytes per piece of a file sent to another computer (`PHONE_UPLOAD.chunkBytes`), and the largest file it takes. */
const PIECE = 3 * 1024 * 1024;
export const MAX_UPLOAD_BYTES = 50_000_000;

/** Send `file` to the computer `chatId` is on, which attaches it to the chat. A path of this computer means nothing there. */
export async function uploadToChat(chatId: string, file: File, name: string): Promise<void> {
  if (!file.size) throw new Error('The file is empty.');
  if (file.size > MAX_UPLOAD_BYTES) throw new Error('A chat on another computer takes files up to 50 MB.');
  const upload = crypto.randomUUID();
  for (let offset = 0; offset < file.size; offset += PIECE) {
    const bytes = new Uint8Array(await file.slice(offset, offset + PIECE).arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    await window.nekko.uploadAttachment(chatId, upload, name, offset, file.size, btoa(binary));
  }
}
