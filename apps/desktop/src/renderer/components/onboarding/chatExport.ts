/**
 * Setup's "Your old chats" page shows only when a data export from another
 * assistant is sitting in Downloads. The check is by file name alone (nothing
 * is opened or read): the names those assistants give their exports.
 */
const EXPORT_NAMES: readonly RegExp[] = [
  // ChatGPT: "chatgpt-export.zip", a bare conversations.json, or OpenAI's hash-and-date zip.
  /^chatgpt[\w .-]*\.(zip|json)$/i,
  /^conversations\.json$/i,
  /^[0-9a-f]{24,}-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}-[0-9a-f]+\.zip$/i,
  // Claude: "data-2026-12-01-09-30-00-batch-0000.zip".
  /^data-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}(-batch-\d+)?\.zip$/i,
  // Grok.
  /^(prod-)?grok[\w .-]*\.(zip|json)$/i,
];

/** The name of the first file that looks like a chat export, else null. */
export function findChatExport(fileNames: readonly string[]): string | null {
  return fileNames.find((name) => EXPORT_NAMES.some((re) => re.test(name))) ?? null;
}

/** Looks in the user's Downloads folder (desktop app only); null when there is none or it can't be read. */
export async function findChatExportInDownloads(): Promise<string | null> {
  try {
    const dir = window.nekko.downloadsDir?.();
    if (!dir) return null;
    const entries = await window.nekko.listDir(dir);
    return findChatExport(entries.filter((e) => !e.dir).map((e) => e.name));
  } catch {
    return null;
  }
}
