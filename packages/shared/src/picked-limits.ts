/**
 * How much a chat's picked skills (Mode panel, Approach > Skills) and saved
 * prompts can add to its system prompt. Mirrors `limit_picked` in
 * crates/nekko-turn/src/plan.rs, which the daemon applies: each text is cut to
 * 16 KB with a marker, and all of them together stop at 64 KB (a text that no
 * longer fits at all is left out). Sizes are UTF-8 bytes. The Context Inspector
 * uses this to count what the daemon will send and to warn when it cuts.
 */

/** The most bytes one picked skill template or saved prompt body adds. */
export const MAX_PICKED_TEXT = 16 * 1024;
/** The most bytes all of a chat's picked texts add together. */
export const MAX_PICKED_TOTAL = 64 * 1024;
/** What a cut text ends with. */
export const CUT_MARKER = '\n[Cut here: this text was longer than the limit.]';

/** The UTF-8 size of a string. */
export function utf8Length(text: string): number {
  let n = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

/** `text` cut to at most `max` bytes, on a character boundary, with the marker after it; or as it is. */
export function capText(text: string, max: number): string {
  if (utf8Length(text) <= max) return text;
  let out = '';
  let n = 0;
  for (const ch of text) {
    const w = utf8Length(ch);
    if (n + w > max) break;
    out += ch;
    n += w;
  }
  return out.trimEnd() + CUT_MARKER;
}

export interface PickedTexts {
  skills: string[];
  prompts: string[];
  /** How many texts were cut short or left out. */
  limited: number;
}

/** The texts the daemon sends: skills first, then prompts, each in pick order, held to the limits. */
export function limitPickedTexts(skills: readonly string[], prompts: readonly string[]): PickedTexts {
  let used = 0;
  let limited = 0;
  const hold = (texts: readonly string[]) => texts.flatMap((text) => {
    const room = Math.min(Math.max(MAX_PICKED_TOTAL - used, 0), MAX_PICKED_TEXT);
    if (room === 0) { limited++; return []; }
    const capped = capText(text, room);
    if (capped !== text) limited++;
    used += Math.min(utf8Length(capped), room);
    return [capped];
  });
  const kept = hold(skills);
  return { skills: kept, prompts: hold(prompts), limited };
}
