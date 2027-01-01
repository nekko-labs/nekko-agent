import { flushSync } from 'react-dom';
import { create } from 'zustand';
import { reducedMotion } from '../motion.js';
import { zoomOf } from '../textScale.js';

/** The one open panel of each Settings page, or null when you closed it. A page you haven't touched shows its own default. */
export const useSettingsPanels = create<Record<string, string | null>>(() => ({}));

/** Open a panel, which closes the one its page had open. */
export const openSettingsPanel = (id: string, page = settingsPageOf(id)): void => useSettingsPanels.setState({ [page]: id });

/** Pages whose panels are pages of their own (decision 0210): the page lists them, and one opens in its place. */
const HUB_PAGES = new Set(['account', 'customize']);
export const isHubPage = (page: string): boolean => HUB_PAGES.has(page);

/** Where each hub page was scrolled to when you left it, for the way back. */
const hubScroll = new Map<string, number>();
/** What opened each hub page's nested page, when it was not its row or tile: Edit on the membership card. */
const hubOpener = new Map<string, { id: string; from: HTMLElement }>();

/** Back from a nested page: the list where you left it, with the row or tile you pressed focused. */
export function leaveSettingsPanel(page: string): void {
  const id = useSettingsPanels.getState()[page];
  flushSync(() => useSettingsPanels.setState({ [page]: null }));
  const group = document.getElementById(`settings-${page}`);
  const scroller = group?.closest<HTMLElement>('.settings-content');
  if (scroller) scroller.scrollTop = hubScroll.get(page) ?? 0;
  const opener = hubOpener.get(page);
  const openers = [...(opener?.id === id && opener.from.isConnected ? [opener.from] : []), ...(group?.querySelectorAll<HTMLElement>(`[data-settings-open="${id}"]`) ?? [])];
  openers.find((o) => o.getClientRects().length)?.focus({ preventScroll: true });
}

/** From inside Settings: open a panel and bring it into view, with the focus the closed one may have held. */
export function goToSettingsPanel(id: string, page = settingsPageOf(id)): void {
  const scroller = document.getElementById(`settings-${page}`)?.closest<HTMLElement>('.settings-content');
  if (isHubPage(page) && !useSettingsPanels.getState()[page]) {
    if (scroller) hubScroll.set(page, scroller.scrollTop);
    const from = document.activeElement;
    if (from instanceof HTMLElement && document.getElementById(`settings-${page}`)?.contains(from)) hubOpener.set(page, { id, from });
    else hubOpener.delete(page);
  }
  openSettingsPanel(id, page);
  requestAnimationFrame(() => {
    // Left again before this frame: the focus is already where going back put it.
    if (useSettingsPanels.getState()[page] !== id) return;
    const panel = document.getElementById(`settings-${id}`);
    if (panel?.hasAttribute('data-nested')) {
      if (scroller) scroller.scrollTop = 0;
      panel.querySelector('button')?.focus({ preventScroll: true });
      return;
    }
    panel?.querySelector('button')?.focus({ preventScroll: true });
    panel?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  });
}

/**
 * Make a change that opens or closes panels, keeping the row you pressed where
 * it is on screen. Only at the top of a page can it not stay (there is nothing
 * left to scroll): the panels then slide to their places instead of jumping.
 */
export function keepInPlace(row: HTMLElement, change: () => void): void {
  const scroller = row.closest<HTMLElement>('.settings-content');
  const page = scroller?.querySelector<HTMLElement>('.settings-page');
  if (!scroller || !page) { change(); return; }
  const panels = [...page.querySelectorAll<HTMLElement>('[data-settings-panel]')].filter((p) => p.getClientRects().length);
  const top = (el: HTMLElement) => el.getBoundingClientRect().top;
  const rowWas = top(row);
  const were = panels.map(top);
  const zoom = zoomOf(scroller);
  // The browser's own anchoring would correct the scroll a second time.
  scroller.style.overflowAnchor = 'none';
  flushSync(change);
  page.style.minHeight = '';
  const want = scroller.scrollTop + (top(row) - rowWas) / zoom;
  // A page that got shorter keeps enough height below to hold the row; changing page drops it.
  if (want + scroller.clientHeight > scroller.scrollHeight) page.style.minHeight = `${want + scroller.clientHeight}px`;
  scroller.scrollTop = want;
  if (Math.abs(top(row) - rowWas) > 1 && !reducedMotion()) {
    panels.forEach((p, i) => {
      const by = (were[i] - top(p)) / zoom;
      if (by) p.animate?.([{ transform: `translateY(${by}px)` }, { transform: 'none' }], { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
    });
  }
  requestAnimationFrame(() => { scroller.style.overflowAnchor = ''; });
}

/** Settings > Account's panels, in page order. */
export const ACCOUNT_PANELS = ['plan', 'cloud', 'fleet', 'hosting', 'profile', 'storage', 'data', 'support'] as const;
export type AccountPanel = (typeof ACCOUNT_PANELS)[number];

/** Pages of their own once, panels now: older links and saved places still name them. */
const PANEL_PAGES: Record<string, string> = {
  ...Object.fromEntries(ACCOUNT_PANELS.map((id) => [id, 'account'])),
  server: 'connectors', connections: 'safety', computers: 'phone',
  fonts: 'customize',
};
export const isPanelPage = (id: string): boolean => Object.hasOwn(PANEL_PAGES, id);
/** The page that answers to `id`. Tools was split; its MCP servers and terminal are on Connectors and tools. */
export const settingsPageOf = (id: string): string => (isPanelPage(id) ? PANEL_PAGES[id] : id === 'tools' ? 'connectors' : id === 'notify' ? 'notifications' : id);
