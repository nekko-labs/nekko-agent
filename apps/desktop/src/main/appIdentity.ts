import type { App, AppDetailsOptions } from 'electron';
import { mkdirSync } from 'fs';
import { join } from 'path';
import { defaultUserDataDir } from '@nekko-agent/profile/user-data';
import { stagingProfileDir } from './profileMove.js';

/** The profile folder name. */
const PROFILE = 'Nekko Agent';

/**
 * Pin the packaged app's profile to a stable folder.
 *
 * Electron derives userData from the product name, so pinning it by hand keeps
 * the profile location independent of display-name details.
 */
export function preservePackagedProfile(app: Pick<App, 'isPackaged' | 'getPath' | 'setPath'>, root = defaultUserDataDir()): void {
  pinProfile(app, join(root, 'desktop'));
}

/**
 * Run this launch on a throwaway profile, leaving the data folder untouched so
 * an older one can move into it (profileMove.ts).
 */
export function useStagingProfile(app: Pick<App, 'setPath'>, root = defaultUserDataDir()): void {
  pinProfile(app, stagingProfileDir(root));
}

function pinProfile(app: Pick<App, 'setPath'>, profile: string): void {
  mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
}

/** electron-builder.yml's appId, which the installer writes on the Start Menu and desktop shortcuts. */
const WINDOWS_APP_ID = 'dev.nekkolabs.nekkoagent';

/**
 * The app's identity on the Windows taskbar (its Application User Model ID).
 *
 * Windows draws a taskbar button from the shortcut with the same ID. Left to
 * itself Electron runs as `electron.app.Nekko Agent`, which no installed
 * shortcut has: the button then came from any stray shortcut a dev run had
 * written, and went blank once that runtime was rebuilt or deleted. A dev run
 * has an ID of its own, so it never lends its icon to the installed app.
 */
export function windowsAppId(packaged: boolean): string {
  return packaged ? WINDOWS_APP_ID : `${WINDOWS_APP_ID}.dev`;
}

/** What the taskbar shows and starts for a window, read from the executable's own icon. */
export function windowsAppDetails(packaged: boolean, exePath: string): AppDetailsOptions {
  return {
    appId: windowsAppId(packaged),
    appIconPath: exePath,
    appIconIndex: 0,
    relaunchCommand: `"${exePath}"`,
    relaunchDisplayName: 'Nekko Agent',
  };
}
