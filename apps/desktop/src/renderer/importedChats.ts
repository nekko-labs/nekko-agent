import type { ImportBatch, ImportedSource, ImportPreview, ImportReceipt, ImportRequest, ImportUndoResult, MemoryEntry } from '@nekko-agent/shared';

const PROVIDER_NAMES: Record<string, string> = { grok: 'Grok', chatgpt: 'ChatGPT', claude: 'Claude' };

/** A provider's name as people know it, or what the export called it. */
export function providerName(provider: string): string {
  const trimmed = provider.trim();

  return PROVIDER_NAMES[trimmed.toLowerCase()] ?? trimmed;
}

/** Whether a chat's messages offer no edit, reset, split or delete: an imported chat is history. */
export function transcriptReadOnly(readOnly: boolean, session: { imported?: ImportedSource } | null | undefined): boolean {
  return readOnly || !!session?.imported;
}

/** What an imported chat says where its composer would be. Plain text: React escapes it. */
export function importedBlock(source: ImportedSource): string {
  const name = providerName(source.provider);

  return name ? `Imported from ${name}. Read-only history` : 'Imported. Read-only history';
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The messages left out for having no text. Only ChatGPT's export says what they were: reasoning
 *  and tool calls (crates/nekko-import/src/chatgpt.rs). Grok's and Claude's just have no text. */
function noTextLine(provider: string, n: number): string {
  const what = provider.trim().toLowerCase() === 'chatgpt' ? (n === 1 ? ' (reasoning or a tool step)' : ' (reasoning and tool steps)') : '';

  return `${count(n, 'message', 'messages')} with no text${what} ${n === 1 ? 'was' : 'were'} left out.`;
}

/** The receipt in words: what came in, then each thing left out. Nothing is said about a zero. */
export function importReceiptLines(r: ImportReceipt): string[] {
  const from = providerName(r.provider);
  const unread = r.unreadable;
  const memoryOnly = !r.imported && !r.duplicates && (r.memoriesImported || r.memoryDuplicates) > 0;

  let first = `${count(r.imported, 'chat', 'chats')} imported from ${from}.`;
  if (!r.imported) first = r.duplicates ? `No new chats: all ${r.duplicates} were already here.` : 'No chats found in this export.';
  if (memoryOnly) first = r.memoriesImported ? `${count(r.memoriesImported, 'memory note', 'memory notes')} imported from ${from}.` : '';

  return [
    first,
    r.imported && r.duplicates ? `${r.duplicates} ${r.duplicates === 1 ? 'was' : 'were'} already here and ${r.duplicates === 1 ? 'was' : 'were'} left as ${r.duplicates === 1 ? 'it is' : 'they are'}.` : '',
    r.attachmentTexts ? (r.attachmentTexts === 1 ? "1 attachment's text was kept on its message." : `${r.attachmentTexts} attachments' text was kept on their messages.`) : '',
    r.offBranchMessages ? `${count(r.offBranchMessages, 'message', 'messages')} on other branches of a chat ${r.offBranchMessages === 1 ? 'was' : 'were'} left out.` : '',
    r.otherSenderMessages ? `${count(r.otherSenderMessages, 'system message was', 'system messages were')} left out.` : '',
    r.missingAttachments ? `${count(r.missingAttachments, 'attachment was', 'attachments were')} not brought over.` : '',
    r.noTextMessages ? noTextLine(r.provider, r.noTextMessages) : '',
    r.empty ? `${count(r.empty, 'empty chat was', 'empty chats were')} skipped.` : '',
    unread ? `${count(unread, 'chat', 'chats')} could not be read.` : '',
    r.rejectedEntries ? `${count(r.rejectedEntries, 'file in the archive was', 'files in the archive were')} refused.` : '',
    !memoryOnly && r.memoriesImported ? `${count(r.memoriesImported, 'memory note', 'memory notes')} imported.` : '',
    r.memoryDuplicates ? `${count(r.memoryDuplicates, 'memory note was', 'memory notes were')} already here and ${r.memoryDuplicates === 1 ? 'was left as it is' : 'were left as they are'}.` : '',
  ].filter(Boolean);
}

/** The chats a preview starts with ticked: every one that is not already here. Memory entries
 *  start unticked: one becomes memory only after the person has read and picked it. */
export function defaultImportPick(preview: ImportPreview): Set<string> {
  return new Set(preview.chats.filter((c) => !c.alreadyImported).map((c) => c.externalId));
}

/** What the file holds, in words, before anything is written. */
export function importPreviewLines(p: ImportPreview): string[] {
  const from = providerName(p.provider);
  const anyChats = p.chats.length || p.empty || p.unreadable || p.repeated;
  const anyMemory = p.memories.length || p.memorySkipped;
  if (!anyChats && !anyMemory) return ['No chats found in this export.'];
  const already = p.chats.filter((c) => c.alreadyImported).length;
  const memoryAlready = p.memories.filter((m) => m.alreadyImported).length;

  return [
    anyChats ? `${count(p.chats.length, 'chat', 'chats')} in this ${from} export.` : '',
    already ? `${already} ${already === 1 ? 'is' : 'are'} already here.` : '',
    p.repeated ? `${count(p.repeated, 'chat is', 'chats are')} listed twice in the file and shown once.` : '',
    p.empty ? `${count(p.empty, 'empty chat', 'empty chats')} will be skipped.` : '',
    p.unreadable ? `${count(p.unreadable, 'chat', 'chats')} could not be read.` : '',
    p.rejectedEntries ? `${count(p.rejectedEntries, 'file in the archive was', 'files in the archive were')} refused.` : '',
    anyMemory ? `${count(p.memories.length, 'saved memory entry', 'saved memory entries')} in this ${from} export.` : '',
    memoryAlready ? `${memoryAlready} ${memoryAlready === 1 ? 'is' : 'are'} already here.` : '',
    p.memorySkipped ? `${count(p.memorySkipped, 'empty or oversized entry', 'empty or oversized entries')} will be skipped.` : '',
    p.memories.length ? 'Read an entry before you pick it: a picked entry becomes part of what Nekko remembers about you.' : '',
    p.accountEmail ? `From the ${from} account ${p.accountEmail}.` : '',
    p.accountMatch === 'different' ? `That is not the ${from} account signed in here.` : '',
    p.chats.length ? 'They sync like your other chats.' : '',
  ].filter(Boolean);
}

/** A failed import in words: why, and that it left nothing behind. */
export function importFailedLines(message: string): string[] {
  return [`Import failed: ${message}`, 'Nothing was imported.'];
}

/** Whose chats to offer to bring in once a provider of this kind is connected (Q5), or null. */
export function importOfferFor(kind: string): string | null {
  if (kind === 'chatgpt') return 'ChatGPT';
  if (kind === 'anthropic' || kind === 'claude-code') return 'Claude';

  return null;
}

export function importButtonLabel(chats: number, memories: number): string {
  const parts = [chats ? count(chats, 'chat', 'chats') : '', memories ? count(memories, 'memory note', 'memory notes') : ''].filter(Boolean);

  return parts.length ? `Import ${parts.join(' and ')}` : 'Pick something to import';
}

/** What an undo did, in one line. */
export function importUndoneLine(u: ImportUndoResult): string {
  const things = (chats: number, notes: number) =>
    [chats ? count(chats, 'chat', 'chats') : '', notes ? count(notes, 'memory note', 'memory notes') : ''].filter(Boolean).join(' and ');
  const removed = things(u.removed, u.memoriesRemoved);
  const kept = things(u.kept, u.memoriesKept);
  const keptMany = u.kept + u.memoriesKept > 1;
  if (!removed && !kept) return 'Nothing left to undo.';

  return [
    'Import undone.',
    removed ? `${removed} removed.` : '',
    kept ? `${kept} ${keptMany ? 'were' : 'was'} kept because you changed ${keptMany ? 'them' : 'it'}.` : '',
  ].filter(Boolean).join(' ');
}

const brought = (b: ImportBatch) =>
  [b.chats ? count(b.chats, 'chat', 'chats') : '', b.memories ? count(b.memories, 'memory note', 'memory notes') : ''].filter(Boolean).join(' and ');

/** What Undo asks before it removes an import. */
export function importUndoAsk(b: ImportBatch): string {
  return `Remove ${brought(b) || 'this import'}?`;
}

/** The memory notes an import brought: each is tagged with its batch (crates/nekko-workspace/src/memory.rs). */
export function importedNotes(notes: MemoryEntry[], batchId: string): MemoryEntry[] {
  return notes.filter((n) => n.tags.includes(`import-${batchId}`));
}

/** One earlier import, as a line in the list: where from, what it brought, when. */
export function importBatchLine(b: ImportBatch): string {
  const what = b.interrupted ? 'stopped before it finished, nothing kept' : brought(b);

  return [providerName(b.provider) || 'Import', what, b.importedAt ? new Date(b.importedAt).toLocaleDateString() : ''].filter(Boolean).join(' · ');
}

/** A failed import, with what Retry runs again and the interrupted row it would clear. */
export interface ImportFailure {
  message: string;
  request: ImportRequest;
  retrying?: string;
}

/**
 * Run one import. `retrying` is an interrupted import whose row goes once this one has worked.
 * Clearing that row is not part of the import: if it fails, the import still reads as done.
 */
export async function runImport(
  api: { importExport: (request: ImportRequest) => Promise<ImportReceipt>; undoImport: (batchId: string) => Promise<ImportUndoResult> },
  request: ImportRequest,
  retrying?: string,
): Promise<{ receipt: ImportReceipt | null; failure: ImportFailure | null }> {
  let receipt: ImportReceipt;
  try {
    receipt = await api.importExport(request);
  } catch (e) {
    return { receipt: null, failure: { message: (e as Error).message, request, ...(retrying ? { retrying } : {}) } };
  }

  if (retrying) await api.undoImport(retrying).catch(() => undefined);

  return { receipt, failure: null };
}
