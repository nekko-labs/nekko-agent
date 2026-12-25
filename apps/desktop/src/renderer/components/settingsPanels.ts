import { create } from 'zustand';

/** The Settings panels you opened or closed, by id. One you haven't touched keeps its own default. */
export const useSettingsPanels = create<Record<string, boolean>>(() => ({}));

export const setSettingsPanel = (id: string, open: boolean): void => useSettingsPanels.setState({ [id]: open });

/** From inside Settings: open a panel, leaving the others as they are, and bring it into view. */
export function goToSettingsPanel(id: string): void {
  setSettingsPanel(id, true);
  requestAnimationFrame(() => document.getElementById(`settings-${id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
}

/** Settings > Account's panels, in page order. */
export const ACCOUNT_PANELS = ['plan', 'cloud', 'fleet', 'hosting', 'profile', 'storage', 'data', 'support'] as const;
export type AccountPanel = (typeof ACCOUNT_PANELS)[number];

/** Pages of their own once, panels now: older links and saved places still name them. */
const PANEL_PAGES: Record<string, string> = {
  ...Object.fromEntries(ACCOUNT_PANELS.map((id) => [id, 'account'])),
  server: 'connectors', connections: 'safety', computers: 'phone',
};
export const isPanelPage = (id: string): boolean => Object.hasOwn(PANEL_PAGES, id);
/** The page that answers to `id`. Tools was split; its MCP servers and terminal are on Connectors and tools. */
export const settingsPageOf = (id: string): string => (isPanelPage(id) ? PANEL_PAGES[id] : id === 'tools' ? 'connectors' : id);
