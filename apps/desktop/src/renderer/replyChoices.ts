/**
 * Reply choices (#5403): a reply offers several independent suggestions as a
 * ```` ```choices ```` fenced block, the person ticks the ones they want (and
 * can add a note), and Send turns the picks into their next message.
 *
 * The block is a plain Markdown list inside the fence, so it still reads as a
 * list wherever it is not drawn (the phones until they catch up, exports,
 * Copy). Ordinary `- [ ]` task lists are never choosable.
 *
 * Nothing new is stored: the sent message is readable text the model acts on,
 * and the same text, parsed back here, is the structured selection that locks
 * the block and shows what was picked.
 */

/** The fence language the model writes, as the system prompt teaches it (nekko-context `CHOICES_RULE`). */
export const CHOICES_FENCE = 'choices';

export interface ReplyChoiceItem {
  /** The item as written, Markdown included; the sent message quotes it verbatim. */
  text: string;
  /** Written `- [x]`: the reply recommends it, so it starts ticked. */
  suggested: boolean;
}

export interface ReplyChoices {
  /** Words above the first item (the question), if any. */
  title?: string;
  items: ReplyChoiceItem[];
}

/** Enough for any honest list of suggestions; a longer one stays a code block. */
export const MAX_CHOICES = 30;

const ITEM_RE = /^\s{0,3}(?:[-*+]|\d{1,3}[.)])\s+(?:\[([ xX])\]\s+)?(.*\S)\s*$/;

/** True for a fence language that marks a choosable list. */
export function isChoicesFence(lang: string): boolean {
  return lang.trim().toLowerCase() === CHOICES_FENCE;
}

/**
 * The block's body as choices, or null when it is not a usable list (no
 * items, too many, or the same item twice), so it renders as code instead.
 * Lines before the first item are the title; an indented line after an item
 * continues it.
 */
export function parseChoices(body: string): ReplyChoices | null {
  const items: ReplyChoiceItem[] = [];
  const title: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const item = ITEM_RE.exec(line);
    if (item) {
      items.push({ text: item[2].trim(), suggested: !!item[1] && item[1] !== ' ' });
    } else if (items.length && /^\s/.test(line)) {
      items[items.length - 1].text += ` ${line.trim()}`;
    } else if (!items.length) {
      title.push(line.trim());
    } else {
      return null;
    }
  }
  if (!items.length || items.length > MAX_CHOICES) return null;
  const seen = new Set(items.map((i) => i.text));
  if (seen.size !== items.length) return null;
  return { title: title.length ? title.join(' ') : undefined, items };
}

const NONE = 'None of these.';
const NOTE = 'Note: ';

/**
 * The person's next message for these picks: readable text the model can act
 * on, quoting each picked item as the reply wrote it. Empty when there is
 * nothing to send (no pick and no note).
 */
export function composeChoiceAnswer(items: readonly string[], note = ''): string {
  const trimmed = note.trim();
  const parts: string[] = [];
  if (items.length) parts.push(`${items.length === 1 ? 'Do this' : 'Do these'}:\n${items.map((t, i) => `${i + 1}. ${t}`).join('\n')}`);
  else if (trimmed) parts.push(NONE);
  if (trimmed) parts.push(`${NOTE}${trimmed}`);
  return parts.join('\n\n');
}

export interface ChoiceAnswer {
  /** Indexes into the block's items, in the block's order. */
  picked: number[];
  note?: string;
}

/**
 * What a sent message picked from `choices`, or null when the message is not
 * an answer to this block (the person replied in their own words, or the
 * message names an item the block does not have).
 */
export function parseChoiceAnswer(message: string, choices: ReplyChoices): ChoiceAnswer | null {
  const text = message.replace(/\r\n/g, '\n').trim();
  const head = /^(?:Do (?:this|these):\n((?:\d+\. .*(?:\n|$))+)|None of these\.)/.exec(text);
  if (!head) return null;
  let rest = text.slice(head[0].length).trim();
  let note: string | undefined;
  if (rest.startsWith(NOTE)) {
    note = rest.slice(NOTE.length).trim();
    rest = '';
  }
  if (rest) return null;
  const picked: number[] = [];
  for (const line of (head[1] ?? '').split('\n').filter(Boolean)) {
    const at = choices.items.findIndex((item) => item.text === line.replace(/^\d+\. /, '').trim());
    if (at < 0 || picked.includes(at)) return null;
    picked.push(at);
  }
  if (!picked.length && !note) return null;
  return { picked: picked.sort((a, b) => a - b), note };
}

interface MessageLike {
  id: string;
  role: string;
  content: string;
}

/**
 * The first message the person sent after reply `messageId`, or null while
 * there is none (the block is still open). A watch's wake-up is the agent
 * continuing, not the person, so it is skipped.
 */
export function nextUserMessage(messages: readonly MessageLike[], messageId: string, isWake: (content: string) => boolean = () => false): string | null {
  const at = messages.findIndex((m) => m.id === messageId);
  if (at < 0) return null;
  for (let i = at + 1; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'user' && !isWake(m.content)) return m.content;
  }
  return null;
}

/** A finished reply can omit the fence. Only promote an explicit fixes section,
 * never examples, ordinary task lists, or a second picker in the same reply. */
export function withRecommendedFixes(text: string): string {
  if (text.includes('```') || text.includes('~~~')) return text;
  const heading = /^(?:#{1,6} +Recommended fix(?:es)?|\*\*Recommended fix(?:es)?:?\*\*):?[ \t]*\r?$/im;
  const match = heading.exec(text);
  if (!match) return text;
  const rest = text.slice(match.index + match[0].length).replace(/^\s*\n/, '');
  const lines = rest.split(/\r?\n/);
  const end = lines.findIndex(line => !/^[-*+] +(?! *\[[ xX]\])\S/.test(line));
  if (end !== -1 && lines[end].trim()) return text;
  const body = lines.slice(0, end < 0 ? lines.length : end).join('\n');
  if ((parseChoices(body)?.items.length ?? 0) < 2) return text;
  const tail = end < 0 ? '' : lines.slice(end).join('\n');
  return text.slice(0, match.index) + '```choices\nWhich fixes should I make?\n' + body + '\n```\n' + tail;
}
