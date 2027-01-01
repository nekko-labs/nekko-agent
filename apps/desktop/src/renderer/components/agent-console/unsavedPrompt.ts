import type { ChatMessage } from '@nekko-agent/shared';

/** How far the engine's clock may trail the window's when it stamps a saved prompt. */
const CLOCK_SLACK_MS = 60_000;

/**
 * A prompt this pane sent that the saved chat does not have yet, or null.
 *
 * A turn saves its prompt only once it starts, and a Claude Agent turn waits
 * for the chat's Claude Code first (a wake-up turn may hold it for minutes).
 * Every re-read of the chat meanwhile replaced the pane's optimistic copy, so
 * the prompt went missing until its turn began. It stays on screen until a
 * saved user message with the same text, sent no earlier, takes its place.
 */
export function unsavedPrompt(saved: ChatMessage[], sent: ChatMessage | null): ChatMessage | null {
  if (!sent) return null;
  const landed = saved.some((m) => m !== sent && m.role === 'user' && m.content === sent.content && m.createdAt >= sent.createdAt - CLOCK_SLACK_MS);
  return landed ? null : sent;
}

/** A composer's contents: what a send clears and a refused send puts back. */
export interface ComposerContents {
  text: string;
  images: string[];
  videos: string[];
  paths: string[];
}

const blank = (c: ComposerContents) => !c.text.trim() && !c.images.length && !c.videos.length && !c.paths.length;

/**
 * What a send that has settled gives back to the composer, or null.
 *
 * The composer empties the moment a prompt is sent, before the engine admits
 * the turn. A refusal at admission (a provider it will not use, a Claude
 * account check, a worktree that could not be made) arrives as an error with
 * nothing saved, so the prompt existed nowhere. When the saved chat does not
 * have the prompt, the composer gets it back, unless something new has been
 * typed there since: that is never overwritten.
 */
export function refusedDraft(
  saved: ChatMessage[],
  sent: ChatMessage,
  kept: ComposerContents,
  current: ComposerContents | null,
  beforePhoto?: ReadonlySet<string>,
  activeRun = false,
): ComposerContents | null {
  if (blank(kept) || (activeRun && !beforePhoto)) return null;
  if (beforePhoto) {
    // An older identical prompt is not a receipt for this send.
    if (saved.some((m) => !beforePhoto.has(m.id) && m.role === 'user' && m.content === sent.content &&
      JSON.stringify(m.images ?? []) === JSON.stringify(sent.images ?? []))) return null;
  } else if (unsavedPrompt(saved, sent) === null) return null;
  if (current && beforePhoto) {
    const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
    if (current.text || current.images.length || !same(current.paths, kept.paths) || !same(current.videos, kept.videos)) {
      // Restore only what Photo consumed. Keep newer work first and never reattach removed files.
      return {
        ...current,
        text: current.text === kept.text ? current.text : [current.text, kept.text].filter(Boolean).join('\n\n'),
        images: [...current.images, ...kept.images.filter(image => !current.images.includes(image))],
      };
    }
  } else if (current && !blank(current)) return null;
  return kept;
}

/** The transcript on screen, ending with the unsaved prompt when it has dropped out. */
export function withUnsavedPrompt(shown: ChatMessage[], unsaved: ChatMessage | null): ChatMessage[] {
  return unsaved && !shown.includes(unsaved) ? [...shown, unsaved] : shown;
}
