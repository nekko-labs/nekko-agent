/**
 * The recovery key as people type it: 11 groups of 5, in the alphabet the
 * engine reads (crates/nekko-sync/src/recovery.rs), where O is 0 and I and L
 * are 1. Only the engine can say whether a whole key is right.
 */
export const KEY_GROUPS = 11;
export const GROUP = 5;
const ALPHABET = /^[0-9A-HJKMNP-TV-Z]*$/;

/** Upper case, no spaces or dashes, and look-alikes as the engine reads them. */
export const normalizeKey = (text: string): string => text.toUpperCase().replace(/[\s\-–—]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
export const emptyKey = (): string[] => Array.from({ length: KEY_GROUPS }, () => '');
export const keyIsFull = (groups: string[]): boolean => groups.every((g) => g.length === GROUP);

/** What `text` typed or pasted into group `at` makes of the groups: the extra flows into the ones after it. A whole key fills them all, wherever it lands. */
export function enterKey(groups: string[], at: number, text: string): { groups: string[]; next: number } {
  const clean = normalizeKey(text);
  const from = clean.length >= GROUP * KEY_GROUPS ? 0 : at;
  const next = [...groups];
  if (clean.length <= GROUP) { next[at] = clean; return { groups: next, next: clean.length === GROUP ? Math.min(at + 1, KEY_GROUPS - 1) : at }; }
  let i = from;
  for (let rest = clean; rest && i < KEY_GROUPS; i++, rest = rest.slice(GROUP)) next[i] = rest.slice(0, GROUP);
  return { groups: next, next: Math.min(next[i - 1].length === GROUP ? i : i - 1, KEY_GROUPS - 1) };
}

export type GroupState = 'typing' | 'full' | 'ok' | 'no';
/** With the key at hand each group is checked on its own. Without it, only letters no key has can be told. */
export function groupState(group: string, expected?: string): GroupState {
  if (!ALPHABET.test(group)) return 'no';
  if (group.length < GROUP) return 'typing';
  return expected === undefined ? 'full' : group === normalizeKey(expected) ? 'ok' : 'no';
}
