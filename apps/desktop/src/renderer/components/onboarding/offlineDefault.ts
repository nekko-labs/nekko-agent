import { STARTER_MODES, defaultSavedMode, savedModes, type AppSettings, type SavedMode } from '@nekko-agent/shared';

type ModeSettings = Pick<AppSettings, 'savedModes' | 'defaultSavedModeId'>;

const offline = (m: SavedMode | undefined) => m?.options.offline === true && m.options.models !== 'cloud';

/** New chats start offline: what the mode does decides, because the person may have changed or deleted Local only. */
export const startsOffline = (settings: ModeSettings | null | undefined): boolean => offline(defaultSavedMode(settings));

/**
 * The settings that start new chats on this computer only. Local only when it still is, else a mode
 * setup added before, else a fresh copy under an id nothing uses, so the person's own modes stay as they are.
 */
export function localOnlyDefault(settings: ModeSettings | null | undefined): ModeSettings {
  if (startsOffline(settings)) return { defaultSavedModeId: settings?.defaultSavedModeId };
  const modes = savedModes(settings);
  const own = modes.find((m) => (m.id === 'local' || /^this-computer(-\d+)?$/.test(m.id)) && offline(m));
  if (own) return { defaultSavedModeId: own.id };
  let id = 'this-computer';
  for (let n = 2; modes.some((m) => m.id === id); n++) id = `this-computer-${n}`;
  return { savedModes: [...modes, { ...STARTER_MODES.find((m) => m.id === 'local')!, id }], defaultSavedModeId: id };
}
