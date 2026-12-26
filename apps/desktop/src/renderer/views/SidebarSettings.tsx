import React from 'react';
import type { AppSettings } from '@nekko-agent/shared';
import { SettingRow, SettingsSection } from '../components/SettingsSection.js';
import { LOCKED_RAIL, isRailGroup, navOrder, railItemVisible, railTree } from '../nav-order.js';
import { RAIL_KEYS, railItem, type RailKey } from '../railItems.js';
import { useStore, viewEnabled, type View } from '../store.js';
import { useT } from '../i18n.js';
import { Toggle } from './SettingsView.js';
import { tx, useTexts } from '../texts.js';

/**
 * Settings > Look and layout > Sidebar and places: every rail item in rail order, each with a
 * switch. Right-click > Hide in the rail turns one off; this is where it comes
 * back. Agents and Settings always show, so they are not listed.
 */
export function SidebarSettings({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => unknown }) {
  useTexts();
  const t = useT();
  // Read so the list redraws when Fleet comes or goes (viewEnabled reads it).
  useStore((s) => s.hasFleet);
  const tree = railTree(navOrder(RAIL_KEYS, settings.navOrder), (k: RailKey) => !LOCKED_RAIL.includes(k) && (isRailGroup(k) || viewEnabled(k as View, settings)));
  const views = settings.sidebarViews;
  const row = (key: RailKey, inGroup: boolean) => {
    const label = t(railItem(key).labelKey);
    return (
      <SettingRow
        key={key}
        className={inGroup ? 'pl-5' : undefined}
        title={label}
        control={<Toggle aria-label={tx('Show {page} in sidebar', { page: label })} on={railItemVisible(key, views)} onChange={(v) => update({ sidebarViews: { ...views, [key]: v } })} />}
      />
    );
  };
  return (
    <SettingsSection id="settings-sidebar" title={tx('Sidebar')} help={tx('Right-click an item in the sidebar to hide it, and turn it back on here.')}>
      {tree.flatMap((n) => [row(n.key, false), ...(n.children ?? []).map((c) => row(c, true))])}
    </SettingsSection>
  );
}
