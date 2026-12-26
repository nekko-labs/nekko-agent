/** The start of a Markdown or text file as plain lines, for a small picture of it. Never markup. */
export type DocumentLine =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'text' | 'code'; text: string }
  | { kind: 'blank' }
  | { kind: 'fence' };

/** Only this much of a file is looked at, whatever its size. */
const MAX_CHARS = 24_000;
const MAX_LINES = 160;

/** Underscores inside a word stay: `credential_proxy` is a name, not emphasis. */
const inlineText = (text: string) => text
  .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  .replace(/[`*~]/g, '').replace(/(?<!\w)_+|_+(?!\w)/g, '');

/** Drops frontmatter, table rules, links and emphasis marks. A `.txt` file is kept as written. */
export function documentLines(path: string, content: string): DocumentLine[] {
  const markdown = !/\.txt$/i.test(path);
  const lines = content.slice(0, MAX_CHARS).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').split(/\r?\n/).slice(0, MAX_LINES);
  const out: DocumentLine[] = [];
  let code = false, frontmatter = markdown && lines[0]?.trim() === '---';
  lines.forEach((line, i) => {
    if (frontmatter) { if (i > 0 && /^(---|\.\.\.)\s*$/.test(line)) frontmatter = false; return; }
    if (markdown && /^\s*(```|~~~)/.test(line)) { code = !code; out.push({ kind: 'fence' }); return; }
    if (!line.trim()) { out.push({ kind: 'blank' }); return; }
    if (code) { out.push({ kind: 'code', text: line }); return; }
    if (!markdown) { out.push({ kind: 'text', text: line }); return; }
    if (/^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(line)) return;
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) { out.push({ kind: 'blank' }); return; }
    const text = inlineText(heading ? heading[2] : line.replace(/^\s*[-+*]\s+/, '• ').replace(/^\s*>\s?/, ''));
    out.push(heading ? { kind: 'heading', level: heading[1].length, text } : { kind: 'text', text });
  });
  return out;
}

export type DocumentBlock = { kind: 'title' | 'heading' | 'text' | 'item' | 'code'; text: string };

/** The lines as the few blocks a card has room for: a hard-wrapped paragraph is one block again. */
export function documentBlocks(path: string, content: string, max = 16): DocumentBlock[] {
  const blocks: DocumentBlock[] = [];
  const keepLines = /\.txt$/i.test(path);
  let open = false;
  for (const line of documentLines(path, content)) {
    if (line.kind === 'blank' || line.kind === 'fence') { open = false; continue; }
    const last = blocks.at(-1);
    if (line.kind === 'code') {
      if (open && last?.kind === 'code') last.text += `\n${line.text}`;
      else if (blocks.length < max) blocks.push({ kind: 'code', text: line.text });
      else break;
      open = true;
      continue;
    }
    if (line.kind === 'heading') {
      if (blocks.length >= max) break;
      blocks.push({ kind: line.level === 1 ? 'title' : 'heading', text: line.text.trim() });
      open = false;
      continue;
    }
    const row = !keepLines && /^\s*\|/.test(line.text);
    const text = row ? line.text.split('|').map((cell) => cell.trim()).filter(Boolean).join(' · ') : line.text.trim();
    if (!text) continue;
    const item = !keepLines && (row || /^(?:•|\d+[.)])\s/.test(text));
    if (open && !item && last && (last.kind === 'text' || last.kind === 'item')) { last.text += `${keepLines ? '\n' : ' '}${text}`; continue; }
    if (blocks.length >= max) break;
    blocks.push({ kind: item ? 'item' : 'text', text });
    open = !row;
  }
  // The card shows about ten lines; nothing longer belongs in the page.
  return blocks.map((block) => ({ ...block, text: block.text.slice(0, 600) }));
}
