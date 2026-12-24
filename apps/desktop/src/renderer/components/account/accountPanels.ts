import { create } from 'zustand';

/** The fold-out panels of Settings > Account, in page order. */
export const ACCOUNT_PANELS = ['plan', 'cloud', 'fleet', 'hosting', 'profile', 'storage', 'data', 'support'] as const;
export type AccountPanel = (typeof ACCOUNT_PANELS)[number];
export const isAccountPanel = (id: string): id is AccountPanel => (ACCOUNT_PANELS as readonly string[]).includes(id);

/** What the fleet in Settings says about itself, for the panel's line and the membership card. */
export interface FleetGlance { name: string; role: string; people: number; computers: number; online: number }

interface AccountPanelsState {
  /** `null` until a panel is opened or closed: the page then picks what to show first. */
  open: AccountPanel[] | null;
  fleet: FleetGlance | null;
}

export const useAccountPanels = create<AccountPanelsState>(() => ({ open: null, fleet: null }));

export function toggleAccountPanel(id: AccountPanel, shown: boolean): void {
  useAccountPanels.setState(({ open }) => ({ open: shown ? (open ?? []).filter((p) => p !== id) : [...(open ?? []), id] }));
}

/** Open one panel, leaving the others as they are. */
export function showAccountPanel(id: AccountPanel): void {
  useAccountPanels.setState(({ open }) => (open?.includes(id) ? {} : { open: [...(open ?? []), id] }));
}

/** From inside the page: open a panel and bring it into view. */
export function goToAccountPanel(id: AccountPanel): void {
  showAccountPanel(id);
  requestAnimationFrame(() => document.getElementById(`settings-${id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
}

/** Older links and saved places name pages that are panels now. */
export const settingsPageOf = (id: string): string => (isAccountPanel(id) ? 'account' : id);
