import type { Profile } from '@nekko-agent/shared';
import { PROFILE_CATS } from '../../profileCats.js';
import { newProfileId } from '../../profiles.js';

/**
 * In the open account menu, 1..9 switches to that row's profile. Not a global chord:
 * Ctrl+1..9 selects a wall window and Ctrl/Cmd+Shift+1..2 picks the wall layout.
 */
export function profileShortcutIndex(e: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'key'>, target?: EventTarget | null): number | null {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  if (typeof HTMLElement !== 'undefined' && target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return null;
  return /^[1-9]$/.test(e.key) ? Number(e.key) - 1 : null;
}

/** A new profile's starting look: the next cat and colour along, so two never start alike. */
export function nextProfileDraft(existing: readonly Profile[]): Profile {
  const n = existing.length;
  return { id: newProfileId(), name: '', color: n % 8, icon: { kind: 'cat', id: PROFILE_CATS[(n * 5) % PROFILE_CATS.length].id }, createdAt: Date.now() };
}

export function chatCountLabel(n: number): string {
  return n === 1 ? '1 chat' : `${n} chats`;
}
