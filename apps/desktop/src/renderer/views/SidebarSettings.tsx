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
  const keys: Array<{ key: RailKey; parent?: RailKey }> = tree.flatMap((n) => [{ key: n.key }, ...(n.children ?? []).map((c) => ({ key: c, parent: n.key }))]);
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
      <div className="places-layout mt-(--q-group)">
        <div className="places-rail" aria-hidden="true">
          {['command' as RailKey, ...keys.map((k) => k.key)].map((key) => {
            const { Icon, labelKey } = railItem(key);
            const at = keys.find((k) => k.key === key);
            return <div key={key} className="places-item" data-on={key === 'command' || railItemVisible(key, views) && (!at?.parent || railItemVisible(at.parent, views))} data-child={at?.parent || undefined}><span><Icon className="h-5 w-5 shrink-0" /><span>{t(labelKey)}</span></span></div>;
          })}
        </div>
        <div className="min-w-0">{keys.map((k) => row(k.key, !!k.parent))}</div>
      </div>
    </SettingsSection>
  );
}
