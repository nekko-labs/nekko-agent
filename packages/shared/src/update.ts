/** App version + auto-update contracts (desktop electron-updater / web refresh). */

export type UpdateState =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'none'
  | 'error';

export interface AppInfo {
  version: string;
  /** System hostname, without the local-network suffix. */
  hostname?: string;
  /** Owner-selected display name, or the system name. */
  computerName?: string;
  /** The name the OS shows people (a Mac's ComputerName, Linux's pretty hostname), else the hostname. */
  systemName?: string;
  platform: string;
  edition: 'desktop' | 'web';
  /** SK-3: whether a phone may quit Nekko Agent here (`app:quit`), the desktop's switch; absent from older computers. */
  quitFromPhone?: boolean;
}

export interface UpdateInfo {
  state: UpdateState;
  /** Version currently running. */
  currentVersion: string;
  /** Newer version available/downloaded, when known. */
  version?: string;
  /** Download progress 0–100 (desktop only). */
  percent?: number;
  /** Where the release notes live. */
  notesUrl: string;
  message?: string;
  edition: 'desktop' | 'web';
  /** When the offered version was released (ISO), from its feed. */
  releaseDate?: string;
  /**
   * What the releases between this version and the offered one brought, by
   * MAJOR.MINOR line, from the highlights file beside the release's feed.
   * Unchecked JSON: read it with `missedLines` (renderer/updateMoments.ts).
   */
  highlights?: unknown;
}

export const RELEASE_NOTES_URL = 'https://github.com/nekko-labs/nekko-agent/releases/latest';
