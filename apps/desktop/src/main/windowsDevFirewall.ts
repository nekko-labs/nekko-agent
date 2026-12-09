import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { MessageBoxOptions } from 'electron';

const pathKey = (path: string) => createHash('sha256').update(resolve(path).toLowerCase()).digest('hex').slice(0, 24);

/** Keep Cargo's output replaceable, without changing Windows Firewall's program path. */
export function windowsDevDaemonPath(appPath: string, userData: string): string {
  return resolve(appPath, '../../target/.nekkod-dev', pathKey(userData), 'nekkod.exe');
}

const EXPLANATION: MessageBoxOptions = {
  type: 'info',
  title: 'Nekko Agent',
  message: 'Windows may ask about network access',
  detail: 'The Nekko service runs on this computer. If you use features that let another device connect, Windows Firewall may ask whether to allow incoming connections.\n\nIf you need those connections, allow Private networks only on a network you trust. Leave Public networks unchecked. Otherwise, you can decline in Windows.',
  buttons: ['Continue', 'Quit for now'],
  defaultId: 1,
  cancelId: 1,
  noLink: true,
};

/** Acknowledges the explanation, not Windows permission. No OS settings are changed. */
export async function confirmWindowsDevFirewall(opts: {
  platform: NodeJS.Platform;
  packaged: boolean;
  devServer: boolean;
  daemonOverride: boolean;
  appPath: string;
  userData: string;
  ask: (options: MessageBoxOptions) => Promise<{ response: number }>;
}): Promise<boolean> {
  if (opts.platform !== 'win32' || opts.packaged || !opts.devServer || opts.daemonOverride) return true;
  const program = windowsDevDaemonPath(opts.appPath, opts.userData);
  const marker = join(opts.userData, 'windows-dev-firewall', pathKey(program));
  try { if (readFileSync(marker, 'utf8') === 'continued') return true; } catch { /* First launch, or the marker could not be read. */ }
  if ((await opts.ask(EXPLANATION)).response !== 0) return false;
  try {
    mkdirSync(dirname(marker), { recursive: true });
    writeFileSync(marker, 'continued');
  } catch (error) {
    console.warn('Could not remember the Windows dev firewall explanation:', error);
  }
  return true;
}
