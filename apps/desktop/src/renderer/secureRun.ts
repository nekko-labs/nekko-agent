import type { SecureRunField, SecureRunState, SecureRunValue } from '@nekko-agent/shared';

/**
 * The secure run card (spec/chat/secure-run-card.md): an agent writes one
 * command with named blanks in a ```` ```secure-run ```` block, the person
 * fills them in here, and the engine runs it. The engine reads the block, from
 * the saved message; this side only shows what it read.
 */
export const SECURE_RUN_FENCE = 'secure-run';

export function isSecureRunFence(lang: string): boolean {
  return lang.trim().toLowerCase() === SECURE_RUN_FENCE;
}

/** The longest value the engine takes, in bytes (nekko-tools `MAX_VALUE`). */
export const MAX_VALUE_BYTES = 64 * 1024;

/** A value on the card, before Run. */
export interface Draft {
  text?: string;
  file?: { name: string; base64: string; note: string; path?: string };
}

/**
 * What was entered and not yet run, by card, so a card scrolled out of the
 * transcript and back keeps it. In this window's memory only: Run, Skip and
 * `DRAFT_MS` clear it.
 */
const drafts = new Map<string, { values: Record<string, Draft>; timer: ReturnType<typeof setTimeout> }>();
export const DRAFT_MS = 15 * 60_000;

export const cardKey = (sessionId: string, messageId: string, body: string) => `${sessionId}\n${messageId}\n${body}`;

export function readDraft(key: string): Record<string, Draft> {
  return drafts.get(key)?.values ?? {};
}

export function saveDraft(key: string, values: Record<string, Draft>): void {
  clearTimeout(drafts.get(key)?.timer);
  drafts.delete(key);
  if (Object.keys(values).length) drafts.set(key, { values, timer: setTimeout(() => drafts.delete(key), DRAFT_MS) });
}

/** The text values alone: what stays on the card once the others are sent. */
export function textOnly(values: Record<string, Draft>, fields: readonly SecureRunField[]): Record<string, Draft> {
  return Object.fromEntries(Object.entries(values).filter(([name]) => fields.some((f) => f.name === name && f.kind === 'text')));
}

export const filled = (d: Draft | undefined): boolean => !!d?.file || !!d?.text?.trim();

/** What goes to the engine; a field left out keeps the value a failed run left there. */
export function toSend(values: Record<string, Draft>): Record<string, SecureRunValue> {
  const out: Record<string, SecureRunValue> = {};
  for (const [name, d] of Object.entries(values)) {
    if (d.file) out[name] = { base64: d.file.base64, fileName: d.file.name, ...(d.file.path ? { path: d.file.path } : {}) };
    else if (d.text?.trim()) out[name] = { text: d.text };
  }
  return out;
}

/** The part of `fileName` the pattern's `*` stands for: `AuthKey_*.p8`. */
export function fromFileName(pattern: string, fileName: string): string | undefined {
  const at = pattern.indexOf('*');
  const [head, tail] = [pattern.slice(0, at), pattern.slice(at + 1)];
  if (at < 0 || fileName.length <= head.length + tail.length || !fileName.startsWith(head) || !fileName.endsWith(tail)) return undefined;
  return fileName.slice(head.length, fileName.length - tail.length);
}

/** How a chosen file reads on the card: never its contents. */
export function fileNote(bytes: Uint8Array): string {
  if (!bytes.includes(0)) {
    const lines = new TextDecoder().decode(bytes).trimEnd().split(/\r\n|\r|\n/).length;
    return `${lines} ${lines === 1 ? 'line' : 'lines'}, hidden`;
  }
  return `${Math.max(1, Math.round(bytes.length / 1024))} KB, hidden`;
}

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export type CommandPart = { text: string } | { field: SecureRunField; path: boolean };

/** Command or input text cut at its blanks, so each shows as its field's name. */
export function commandParts(text: string, fields: readonly SecureRunField[]): CommandPart[] {
  const out: CommandPart[] = [];
  let at = 0;
  for (const m of text.matchAll(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)(\.path)?\s*\}\}/g)) {
    const field = fields.find((f) => f.name === m[1]);
    if (!field) continue;
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ field, path: !!m[2] });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** The person's next message once a card has ended: all the agent hears. */
export function outcomeMessage(title: string, run: Pick<SecureRunState, 'status' | 'exitCode'>): string {
  switch (run.status) {
    case 'worked': return `Ran: ${title}. It worked.`;
    case 'failed': return `Ran: ${title}. It failed${typeof run.exitCode === 'number' ? ` with exit code ${run.exitCode}` : ''}.`;
    case 'stopped': return `Stopped: ${title}.`;
    default: return `Skipped: ${title}.`;
  }
}

/** Share output: the outcome and the redacted output, for the person to read before sending. */
export function outputMessage(title: string, run: SecureRunState): string {
  const text = run.output || 'No output.';
  const fence = text.includes('```') ? '````' : '```';
  return `${outcomeMessage(title, run)}\n\n${fence}text\n${text}\n${fence}`;
}
