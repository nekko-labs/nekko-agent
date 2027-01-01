import type { SkillDef } from '@nekko-agent/shared';

/** A `/` or `@` query being typed: the word after the sigil, and the span `[start, end)` it occupies. */
export interface ComposerTrigger {
  query: string;
  start: number;
  end: number;
}

/** A draft after a menu pick, with where the caret goes. */
export interface ComposerEdit {
  text: string;
  caret: number;
}

/**
 * The `/word` or `@word` that ends at the caret, after a space, a line break or
 * the start of the draft. The caret must sit at the end of the word (the next
 * character is whitespace or nothing), so `a/b`, `http://` and a caret inside
 * a word do not count. A negative caret (a selected range) never triggers.
 */
function tokenAt(draft: string, caret: number, sigil: '/' | '@'): ComposerTrigger | null {
  if (caret < 0 || caret > draft.length) return null;
  if (caret < draft.length && !/\s/.test(draft[caret])) return null;
  const m = draft.slice(0, caret).match(sigil === '/' ? /(?:^|\s)\/([^\s/]*)$/ : /(?:^|\s)@([^\s@]*)$/);
  if (!m) return null;
  return { query: m[1], start: caret - m[1].length - 1, end: caret };
}

/**
 * The slash menu's query, or null when the menu should stay shut. With the
 * caret at the end, a draft that starts with `/` searches its whole line (saved
 * prompts may contain spaces); otherwise the `/word` ending at the caret does.
 */
export function slashTrigger(draft: string, caret = draft.length): ComposerTrigger | null {
  if (caret === draft.length && draft.startsWith('/') && !draft.includes('\n')) return { query: draft.slice(1), start: 0, end: draft.length };
  return tokenAt(draft, caret, '/');
}

/** The `@` file menu's query: the `@word` ending at the caret. */
export function atTrigger(draft: string, caret = draft.length): ComposerTrigger | null {
  return tokenAt(draft, caret, '@');
}

/** Swap a trigger's span for `insert`, with the caret right after it. */
function replaceSpan(draft: string, trigger: ComposerTrigger, insert: string): ComposerEdit {
  return { text: draft.slice(0, trigger.start) + insert + draft.slice(trigger.end), caret: trigger.start + insert.length };
}

/** Swap the slash query for a saved prompt's text, keeping everything around it. */
export function promptSelectionEdit(draft: string, text: string, caret = draft.length): ComposerEdit {
  const trigger = slashTrigger(draft, caret);
  return trigger ? replaceSpan(draft, trigger, text) : { text, caret: text.length };
}

/** Swap the `@query` for the picked file's mention, followed by a space. */
export function fileSelectionEdit(draft: string, relPath: string, caret = draft.length): ComposerEdit {
  const trigger = atTrigger(draft, caret);
  if (!trigger) return { text: draft, caret };
  const spaced = /^\s/.test(draft.slice(trigger.end));
  const edit = replaceSpan(draft, trigger, `@${relPath}${spaced ? '' : ' '}`);
  return spaced ? { ...edit, caret: edit.caret + 1 } : edit;
}

/** Attaching a skill must not consume the prompt; only the slash query is consumed. */
export function skillSelectionEdit(draft: string, skill: SkillDef, caret = draft.length): ComposerEdit {
  // A lone slash query is a skill search, not a prompt. Checking the current
  // draft also keeps text typed after a stale menu was shown.
  if (/^\/\S*$/.test(draft)) {
    const text = skill.kind === 'goal' ? '/goal ' : '';
    return { text, caret: text.length };
  }
  // A `/query` typed into the prompt is consumed; the text around it stays.
  // Removing it mid-line drops one of the two spaces it sat between.
  let edit: ComposerEdit = { text: draft, caret };
  const token = tokenAt(draft, caret, '/');
  if (token) {
    const after = draft.slice(token.end);
    const before = draft.slice(0, token.start);
    edit = { text: before + (/^ /.test(after) && /(^|\s)$/.test(before) ? after.slice(1) : after), caret: token.start };
  }
  if (skill.kind !== 'goal' || /^\/goal\s/i.test(edit.text)) return edit;

  // Goal dispatch still uses the leading command, with the draft as its condition.
  return { text: `/goal ${edit.text}`, caret: edit.caret + '/goal '.length };
}

/** The draft after a skill pick, for callers that don't place the caret. */
export function draftAfterSkillSelection(draft: string, skill: SkillDef, caret = draft.length): string {
  return skillSelectionEdit(draft, skill, caret).text;
}

/** Whether a saved prompt's text is already in the draft. */
export function promptInDraft(draft: string, body: string): boolean {
  return !!body && draft.includes(body);
}

/** The text `draft` has after a saved prompt is added: on a new line at the end, once (a prompt already there stays as it is). */
export function addPromptText(draft: string, body: string): string {
  if (!body || promptInDraft(draft, body)) return draft;
  return draft + (draft && !/\s$/.test(draft) ? '\n' : '') + body;
}

/** The draft without a saved prompt's text (its last occurrence, and the line break `addPromptText` put before it). */
export function removePromptText(draft: string, body: string): string {
  const at = body ? draft.lastIndexOf(body) : -1;
  if (at < 0) return draft;
  const from = at > 0 && draft[at - 1] === '\n' ? at - 1 : at;
  return draft.slice(0, from) + draft.slice(at + body.length);
}

/** Toggle a saved prompt in the draft: in, out. */
export function togglePromptText(draft: string, body: string): string {
  return promptInDraft(draft, body) ? removePromptText(draft, body) : addPromptText(draft, body);
}

/**
 * Close the `/` menu after several picks: the `/query` that opened it is
 * consumed (as one skill pick does), and the saved prompts picked in it, in the
 * order picked, take its place, each once. With no prompt, only the query goes.
 */
export function slashCommitEdit(draft: string, bodies: readonly string[], caret = draft.length): ComposerEdit {
  const fresh = bodies.filter((b, i) => b && bodies.indexOf(b) === i && !promptInDraft(draft, b));
  const trigger = slashTrigger(draft, caret);
  if (!fresh.length) {
    return trigger ? skillSelectionEdit(draft, { kind: 'prompt' } as SkillDef, caret) : { text: draft, caret };
  }
  if (trigger) return replaceSpan(draft, trigger, fresh.join('\n'));
  const text = fresh.reduce(addPromptText, draft);
  return { text, caret: text.length };
}

/**
 * What the saved prompts staged in the `/` menu do when the menu closes. They go into the box only when
 * the user ends the pick (Done, Escape, a click outside, a space, Enter on an empty query: `explicit`).
 * A menu that closes by itself keeps them while the `/query` is still there, and drops them once the
 * trigger text is gone (the user backspaced over it), as that is a change of mind, not a pick.
 */
export function slashStagedOnClose(o: { touched: boolean; explicit: boolean; triggerPresent: boolean }): 'commit' | 'discard' | 'keep' {
  if (!o.touched) return 'keep';
  if (o.explicit) return 'commit';
  return o.triggerPresent ? 'keep' : 'discard';
}

/**
 * What a send does while saved prompts are still staged in the `/` menu (the menu closed on its own because the
 * query matched nothing, and Enter or the send button came next): the picks go into the box and nothing is sent, so
 * the user sees the text that would go and no pick is lost. With nothing staged, the send goes ahead.
 */
export function stagedBeforeSend(o: { touched: boolean; picks: readonly string[] }): 'apply' | 'send' {
  return o.touched && o.picks.length > 0 ? 'apply' : 'send';
}
