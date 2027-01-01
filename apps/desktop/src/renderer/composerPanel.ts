import { useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { THEME_ARRANGEMENTS, type ComposerStyle } from '@nekko-agent/shared';
import { useArrangement } from './arrangement.js';

/*
 * The message box as a panel (#4958): drawn like the terminal panel of a code
 * editor, docked at the bottom of the chat, instead of today's card. Only how
 * it is arranged and drawn changes; the box, its menus and what they do are
 * the same components.
 *
 * The choice is `composerStyle` of the customizations document and stays on
 * this computer: it never syncs or exports. A copy stays here for the first
 * frame, as the layout's does. How tall the panel was dragged is remembered
 * across chats and runs; hidden and maximised last for this run.
 *
 * Two layers (#4960): the person's own choice, `card` or `panel` once they
 * made one, and under it the arrangement the chosen plugin theme names. Their
 * own wins; with none, the arrangement decides, else the card.
 *
 * Nothing here runs per keystroke: the state changes on a click, a drag's
 * release or a shortcut, and the pane subscribes only to what it draws.
 */

const STYLE_KEY = 'nekko.composerStyle';
const HEIGHT_KEY = 'nekko.composer.panelHeight';
/** The smallest a dragged panel gets: its header, a line and the bar. */
export const PANEL_MIN_H = 104;
/** The conversation keeps at least this much of the chat, however tall the panel. */
export const PANEL_TRANSCRIPT_MIN_H = 160;
/** Within this many px of the default (grows with the text) the drag snaps back to it. */
const SNAP = 20;

interface PanelState { style: ComposerStyle | null; height: number | null; hidden: boolean; maximised: boolean }

function readStyle(): ComposerStyle | null {
  try {
    const v = window.localStorage.getItem(STYLE_KEY);
    return v === 'panel' || v === 'card' ? v : null;
  } catch { return null; }
}
function readHeight(): number | null {
  try {
    const n = Number(window.localStorage.getItem(HEIGHT_KEY));
    return Number.isFinite(n) && n >= PANEL_MIN_H ? n : null;
  } catch { return null; }
}

let state: PanelState = { style: readStyle(), height: readHeight(), hidden: false, maximised: false };
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
function set(patch: Partial<PanelState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}
function keep(key: string, value: string | null) {
  try { if (value === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, value); } catch { /* private mode */ }
}

/** The engine's document arrived or changed (`customizations:changed`). */
export function takeComposerStyle(next: unknown) {
  if (next === undefined) return; // an older engine: keep this computer's choice
  const clean: ComposerStyle | null = next === 'panel' || next === 'card' ? next : null;
  if (clean === state.style) return;
  keep(STYLE_KEY, clean);
  set({ style: clean });
}

/** Draws the message box as today's card or as a panel: the person's own choice. Kept on this computer. */
export async function setComposerStyle(style: ComposerStyle): Promise<void> {
  takeComposerStyle(style);
  const doc = await window.nekko?.updateCustomizations?.({ composerStyle: style });
  if (doc) takeComposerStyle(doc.composerStyle);
}

/** What is drawn: the person's own choice, else the chosen theme's arrangement, else the card. */
export function useComposerStyle(): ComposerStyle {
  const mine = useSyncExternalStore(subscribe, () => state.style, () => null);
  const arrangement = useArrangement();
  return mine ?? (arrangement ? THEME_ARRANGEMENTS[arrangement].composerStyle : 'card');
}
/** Whether the panel is hidden down to its header, and whether it fills the chat. */
export function useComposerPanel(): { height: number | null; hidden: boolean; maximised: boolean } {
  const height = useSyncExternalStore(subscribe, () => state.height, () => null);
  const hidden = useSyncExternalStore(subscribe, () => state.hidden, () => false);
  const maximised = useSyncExternalStore(subscribe, () => state.maximised, () => false);
  return { height, hidden, maximised };
}

export const hideComposerPanel = () => set({ hidden: true, maximised: false });
export const showComposerPanel = () => set({ hidden: false });
export const toggleComposerPanel = () => (state.hidden ? showComposerPanel() : hideComposerPanel());
export const toggleComposerMaximised = () => set({ maximised: !state.maximised, hidden: false });
export function setComposerPanelHeight(height: number | null) {
  const clean = height === null ? null : Math.max(PANEL_MIN_H, Math.round(height));
  keep(HEIGHT_KEY, clean === null ? null : String(clean));
  set({ height: clean, maximised: false });
}

/** Ctrl+` (not Cmd: that is the system's own window switch). */
export function isPanelShortcut(e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): boolean {
  return e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (e.key === '`' || e.code === 'Backquote');
}

/** A key that types a character, and not into something else. */
export function isTypingIntoNothing(e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.key.length !== 1) return false;
  const t = e.target;
  if (!(t instanceof HTMLElement)) return true;
  return !(t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A'].includes(t.tagName) || t.closest('[role="dialog"], [role="menu"], [role="listbox"]'));
}

/**
 * Listens, for one chat pane showing the panel, for the shortcut that shows or
 * hides it and for typing while it is hidden. Returns the cleanup. The pane
 * must be on screen to answer, so chats kept mounted behind the scenes stay
 * quiet; a key one pane took is marked handled so a second visible pane
 * doesn't flip it back.
 */
export function listenForPanelKeys(pane: HTMLElement, focusEditor: () => void): () => void {
  const onScreen = () => pane.getClientRects().length > 0;
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !onScreen()) return;
    if (isPanelShortcut(e)) {
      e.preventDefault();
      e.stopPropagation();
      if (state.hidden) { flushSync(showComposerPanel); focusEditor(); } else hideComposerPanel();
      return;
    }
    // Typing in the chat brings it back. Rendered now, so the key lands in the editor.
    if (state.hidden && isTypingIntoNothing(e) && (e.target === document.body || pane.contains(e.target as Node))) {
      flushSync(showComposerPanel);
      focusEditor();
    }
  };
  window.addEventListener('keydown', onKey, true);
  return () => window.removeEventListener('keydown', onKey, true);
}

/**
 * Drag the panel's top edge: up makes it taller, down shorter, the chat never
 * squeezed below PANEL_TRANSCRIPT_MIN_H. Straight onto the box while dragging;
 * the state takes it once, on release. Near the content-fitted size it snaps
 * back to that (null).
 */
export function startPanelResize(e: React.PointerEvent, box: HTMLElement, pane: HTMLElement) {
  e.preventDefault();
  const startY = e.clientY;
  const startH = box.getBoundingClientRect().height;
  const fitted = state.height === null ? startH : null;
  const maxH = Math.max(PANEL_MIN_H, pane.getBoundingClientRect().height - PANEL_TRANSCRIPT_MIN_H);
  let latest: number | null = startH;
  const onMove = (ev: PointerEvent) => {
    const h = Math.round(Math.min(maxH, Math.max(PANEL_MIN_H, startH + startY - ev.clientY)));
    latest = fitted !== null && Math.abs(h - fitted) <= SNAP ? null : h;
    box.style.height = latest === null ? '' : `${latest}px`;
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    document.body.style.cursor = '';
    setComposerPanelHeight(latest);
  };
  document.body.style.cursor = 'row-resize';
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

/** Test seam: back to a clean state. */
export function resetComposerPanelForTests() {
  keep(STYLE_KEY, null);
  keep(HEIGHT_KEY, null);
  state = { style: null, height: null, hidden: false, maximised: false };
  listeners.forEach((l) => l());
}
