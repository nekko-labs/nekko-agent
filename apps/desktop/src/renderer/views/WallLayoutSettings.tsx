import React from 'react';
import type { AppSettings, WallLayout } from '@nekko-agent/shared';
import { loadWallState, saveWallState, toWallSetting } from '../commandWall.js';
import { SettingRow } from '../components/SettingsSection.js';

/** Patch only layout preferences, keeping every window and other wall setting. */
export function wallLayoutPatch(settings: AppSettings, patch: Partial<WallLayout>, storage?: Pick<Storage, 'getItem' | 'setItem'>) {
  const wall = loadWallState(storage, settings.commandWall);
  const next = { ...wall, layout: { ...wall.layout, ...patch } };
  saveWallState(storage, next);
  return { commandWall: toWallSetting(next) };
}

export function WallLayoutSettings({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => unknown }) {
  const storage = typeof localStorage === 'undefined' ? undefined : localStorage;
  const { layout } = loadWallState(storage, settings.commandWall);
  const change = (patch: Partial<WallLayout>) => update(wallLayoutPatch(settings, patch, storage));
  return <div className="mt-(--q-inline)">
    <SettingRow title="Always expand subagents" htmlFor="expand-subagents" detail="Show all subagents in the Agents panel. Off shows two until expanded."
      control={<input id="expand-subagents" className="quiet-switch" type="checkbox" checked={settings.expandSubagents === true} onChange={(e) => update({ expandSubagents: e.target.checked })} />} />
    <SettingRow title="Fixed grid" htmlFor="wall-fixed-grid" detail="Multi-agent lays windows out in even rows and columns that fit how many are open, instead of free-form splits."
      control={<input id="wall-fixed-grid" type="checkbox" checked={!!layout.fixedGrid} onChange={(e) => change({ fixedGrid: e.target.checked })} className="quiet-switch" />} />
  </div>;
}
