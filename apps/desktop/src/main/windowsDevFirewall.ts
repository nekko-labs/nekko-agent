import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const pathKey = (path: string) => createHash('sha256').update(resolve(path).toLowerCase()).digest('hex').slice(0, 24);

/** Keep Cargo's output replaceable, without changing Windows Firewall's program path. */
export function windowsDevDaemonPath(appPath: string, userData: string): string {
  return resolve(appPath, '../../target/.nekkod-dev', pathKey(userData), 'nekkod.exe');
}

/** Acknowledges the explanation, not Windows permission. No OS settings are changed. */
export async function confirmWindowsDevFirewall(opts: {
  platform: NodeJS.Platform;
  packaged: boolean;
  devServer: boolean;
  daemonOverride: boolean;
  appPath: string;
  userData: string;
  ask: () => Promise<boolean>;
}): Promise<boolean> {
  if (opts.platform !== 'win32' || opts.packaged || !opts.devServer || opts.daemonOverride) return true;
  const program = windowsDevDaemonPath(opts.appPath, opts.userData);
  const marker = join(opts.userData, 'windows-dev-firewall', pathKey(program));
  try { if (readFileSync(marker, 'utf8') === 'continued') return true; } catch { /* First launch, or the marker could not be read. */ }
  if (!await opts.ask()) return false;
  try {
    mkdirSync(dirname(marker), { recursive: true });
    writeFileSync(marker, 'continued');
  } catch (error) {
    console.warn('Could not remember the Windows dev firewall explanation:', error);
  }
  return true;
}
