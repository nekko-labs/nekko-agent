import { existsSync, readFileSync, rmSync } from 'fs';
import { dirname, join } from 'path';
import { defaultUserDataDir, legacyUserDataDirs, migrateUserData, prepareUserDataRoot } from '@nekko-agent/profile/user-data';
import { brandEnv } from '@nekko-agent/shared';

/**
 * Moving an older profile into the data folder, at launch.
 *
 * The browser profile lives inside the data folder (`<data>/desktop`), and
 * Chromium opens its profile as soon as Electron is ready. Asking about the move
 * needs a native dialog, which also has to wait for ready. So a launch that has
 * a move to make runs on a throwaway profile beside the data folder
 * (`stagingProfileDir`), does the move while nothing of its own has the
 * destination open, and starts the app again on the moved profile. Windows
 * refuses to rename a folder with open handles, so moving under a running
 * browser could never finish there (EPERM).
 */

export interface ProfilePlaces {
  /** Electron's own userData folder, before the app pins it. */
  previousProfile: string;
  /** The per-user application data folder (`%APPDATA%` on Windows). */
  appData: string;
}

export interface ProfileMove {
  dataDir: string;
  /** The older data folders to choose from. */
  sources: string[];
  /** Why the state of an earlier move could not be read. Nothing is moved then. */
  problem?: string;
}

/** Where the browser runs while an older profile moves in: never inside the data folder. */
export function stagingProfileDir(root = defaultUserDataDir()): string {
  return `${root}-move`;
}

/** Remove what a finished move's launch left. Windows can hold it for a moment; the next launch tries again. */
export function clearStagingProfile(root = defaultUserDataDir()): void {
  try { rmSync(stagingProfileDir(root), { recursive: true, force: true }); } catch { /* still closing */ }
}

/** The move this launch has to make before the data folder can be used, or null. Reads only. */
export function planProfileMove({ previousProfile, appData }: ProfilePlaces): ProfileMove | null {
  if (brandEnv('DATA_DIR')) return null;
  const dataDir = defaultUserDataDir();
  try {
    const journal = join(dataDir, 'migration.json');
    const phase = existsSync(journal) ? (JSON.parse(readFileSync(journal, 'utf8')) as { phase?: string }).phase ?? 'moving' : undefined;
    if (phase === 'complete') return null;
    // An interrupted move resumes from its own source, even once settings.json is across.
    if (phase) return { dataDir, sources: legacyUserDataDirs(undefined, appData) };
    if (existsSync(join(dataDir, 'settings.json'))) return null;
    const own = join(previousProfile, 'nekko-agent');
    const sources = [...new Set([...legacyUserDataDirs(undefined, appData), ...(existsSync(join(own, 'settings.json')) ? [own] : [])])];
    return sources.length ? { dataDir, sources } : null;
  } catch (e) {
    return { dataDir, sources: [], problem: `The record of an earlier move in ${dataDir} could not be read, so nothing was moved. ${(e as Error).message}` };
  }
}

export interface ProfileMoveDeps {
  /** Ask which source to move; its index, or null to cancel. */
  choose: (move: ProfileMove) => number | null;
  /** Say why the move stopped. */
  fail: (title: string, detail: string) => void;
  migrate?: typeof migrateUserData;
}

/** Make the planned move. True when the data folder is ready and the app should start again on it. */
export function runProfileMove(move: ProfileMove, places: ProfilePlaces, deps: ProfileMoveDeps): boolean {
  if (move.problem) { deps.fail('Data migration needs attention', move.problem); return false; }
  // Confirmed up front by the environment, as for the CLI. Anything it cannot settle is asked below.
  if (brandEnv('MIGRATE_DATA') === '1') {
    try { prepareUserDataRoot(); if (!planProfileMove(places)) return true; } catch { /* ask */ }
  }
  const pick = deps.choose(move);
  const source = pick === null ? undefined : move.sources[pick];
  if (!source) return false;
  // In these layouts the browser profile is the data folder's parent.
  const inBrowserProfile = source === join(places.previousProfile, 'nekko-agent') || source === join(places.appData, 'Nekko Agent', 'nekko-agent');
  try { (deps.migrate ?? migrateUserData)(source, move.dataDir, inBrowserProfile ? dirname(source) : undefined); }
  catch (e) { deps.fail('Data migration stopped', (e as Error).message); return false; }
  return true;
}
