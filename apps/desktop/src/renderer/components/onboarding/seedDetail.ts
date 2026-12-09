import { replaceChoices } from '../../simpleMode.js';
import { loadWallState, saveWallState, toWallSetting } from '../../commandWall.js';
import { useStore } from '../../store.js';
import type { WorkUse } from '@nekko-agent/shared';
import { levelChoices, monitorsDefault, type DetailLevel } from './aboutYou.js';

/**
 * The detail level setup used to ask for on its own page, now seeded from what
 * the person picked on You: Software gets what the Developer card did (Detailed,
 * with the Monitors panel open); anything else gets Regular, the defaults.
 */
export const levelForUses = (uses: readonly WorkUse[]): DetailLevel => (uses.includes('code') ? 'detailed' : 'regular');

/** Apply that level's What shows choices and the Monitors panel. Nothing picked leaves everything as it is. */
export async function seedDetailFromUses(uses: readonly WorkUse[]): Promise<void> {
  if (!uses.length) return;
  const level = levelForUses(uses);
  replaceChoices(levelChoices(level));
  const settings = useStore.getState().settings;
  if (!settings) return;
  const storage = typeof localStorage === 'undefined' ? undefined : localStorage;
  const wall = loadWallState(storage, settings.commandWall);
  const monitors = monitorsDefault(level);
  const next = { ...wall, dock: { ...wall.dock, show: monitors, simpleShow: monitors } };
  saveWallState(storage, next);
  useStore.setState({ settings: await window.nekko.updateSettings({ commandWall: toWallSetting(next) }) });
}
