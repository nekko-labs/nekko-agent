import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const pathKey = (path: string) => createHash('sha256').update(resolve(path).toLowerCase()).digest('hex').slice(0, 24);

/**
 * Keep Cargo's output replaceable, without changing Windows Firewall's program path.
 *
 * There used to be a startup card here explaining a possible firewall prompt. It is gone: by default
 * nothing listens beyond this computer, so Windows only asks when the person turns on a feature that
 * does (phone relay, LAN API server or Model Server), and a card before setup only worried people.
 */
export function windowsDevDaemonPath(appPath: string, userData: string): string {
  return resolve(appPath, '../../target/.nekkod-dev', pathKey(userData), 'nekkod.exe');
}
