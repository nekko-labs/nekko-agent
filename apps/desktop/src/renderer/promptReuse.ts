const MAX_SAMPLES = 64;
const MAX_LENGTH = 4000;

function signature(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/gu, ' ').replace(/[.!?]+$/u, '');
}

function oneTypo(a: string, b: string): boolean {
  if (a.length > b.length) return oneTypo(b, a);
  if (a.length < 5 || b.length - a.length > 1 || !/^[a-z]+$/.test(a) || !/^[a-z]+$/.test(b)) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + (a.length === b.length ? 1 : 0)) === b.slice(i + 1);
}

function similar(a: string, b: string): boolean {
  if (a === b) return true;
  const words = a.split(' '), other = b.split(' ');
  if (words.length < 8 || words.length !== other.length) return false;
  const differences = words.flatMap((word, i) => word === other[i] ? [] : [i]);
  return differences.length === 1 && oneTypo(words[differences[0]], other[differences[0]]);
}

/** Recent runs only, in this renderer's memory. Keep the first signature as the
 * anchor so a sequence of tiny edits cannot drift into an unrelated prompt. */
export function createPromptReuseTracker() {
  const recent: { key: string; count: number; offered: boolean }[] = [];
  return (input: string, savedBodies: readonly string[]): boolean => {
    if (input.length > MAX_LENGTH || input.trimStart().startsWith('/')) return false;
    const key = signature(input);
    if (!/[\p{L}\p{N}]/u.test(key) || savedBodies.some((body) => similar(key, signature(body)))) return false;
    const index = recent.findIndex(sample => similar(sample.key, key));
    const sample = index < 0 ? { key, count: 0, offered: false } : recent.splice(index, 1)[0];
    recent.unshift(sample);
    if (recent.length > MAX_SAMPLES) recent.pop();
    if (++sample.count < 3 || sample.offered) return false;
    sample.offered = true;
    return true;
  };
}

export const recordPromptRun = createPromptReuseTracker();

export const PROMPT_SAVE_ACTIONS = [
  { kind: 'prompt', label: 'Save prompt' },
  { kind: 'skill', label: 'Save as skill' },
] as const;
export type PromptSaveKind = typeof PROMPT_SAVE_ACTIONS[number]['kind'];
