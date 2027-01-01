// Attribution stays in the mounted composer. Never save it alongside the draft.
export type PromptDraft = { text: string; suggestion?: { original: string; positions: number[] } };

/** Only an explicit acceptance starts attribution, never typing the same words. */
export function acceptSuggestion(text: string): PromptDraft {
  const positions: number[] = [];
  let offset = 0;
  for (const char of text) { positions.push(offset); offset += char.length; }
  return { text, suggestion: { original: text, positions } };
}

/** Treat each change as replacing one range. Keep only offsets of surviving
 * suggested characters, so separate edits don't count the words between them.
 * Repeated characters can make the exact edit ambiguous. */
export function editPrompt(previous: PromptDraft, text: string): PromptDraft {
  const { text: before, suggestion } = previous;
  if (text === before) return previous;
  if (!suggestion || !text.trim()) return { text };
  if (text === suggestion.original) return acceptSuggestion(text);
  let start = 0;
  while (start < before.length && before[start] === text[start]) start++;
  let end = before.length;
  const delta = text.length - before.length;
  while (end > start && end + delta > start && before[end - 1] === text[end + delta - 1]) end--;
  const positions = suggestion.positions.flatMap(i => i >= end ? [i + delta] : i < start && before.codePointAt(i) === text.codePointAt(i) ? [i] : []);
  return positions.length ? { text, suggestion: { original: suggestion.original, positions } } : { text };
}

export type PromptSource = {
  action: 'custom' | 'mixed' | 'suggested';
  detail: 'chars_0' | 'chars_1_20' | 'chars_21_100' | 'chars_101_500' | 'chars_501_plus';
};

function source(suggested: boolean, count: number, edited = false): PromptSource | undefined {
  if (!suggested && !count) return undefined;
  return {
    action: !suggested ? 'custom' : edited || count ? 'mixed' : 'suggested',
    detail: !count ? 'chars_0' : count <= 20 ? 'chars_1_20' : count <= 100 ? 'chars_21_100' : count <= 500 ? 'chars_101_500' : 'chars_501_plus',
  };
}

// Stop at the last bucket even for a large paste. Count Unicode code points.
function characters(text: string, retained = 0): number {
  let n = -retained;
  for (const _ of text) if (++n > 500) break;
  return n;
}

export function draftSource({ text, suggestion }: PromptDraft): PromptSource | undefined {
  const trimmed = text.trim();
  if (!suggestion || !trimmed) return source(false, characters(trimmed));
  if (suggestion.original.trim() === trimmed) return source(true, 0);
  const start = text.length - text.trimStart().length;
  const retained = suggestion.positions.filter(i => i >= start && i < start + trimmed.length).length;
  return source(retained > 0, characters(trimmed, retained), true);
}

/** Count a card once, before adding generated labels, action results or formatting. */
export function choiceSource(answers: readonly { labels: readonly string[]; note?: string }[]): PromptSource | undefined {
  return source(answers.some(a => a.labels.length > 0), answers.reduce((n, a) => n + characters(a.note?.trim() ?? ''), 0));
}

export const suggestedReply: PromptSource = { action: 'suggested', detail: 'chars_0' };
