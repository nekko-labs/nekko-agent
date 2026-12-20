import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { windowsDevDaemonPath } from './windowsDevFirewall.js';

describe('Windows development daemon path', () => {
  it('keeps separate runtime paths for separate checkouts or profiles', () => {
    const root = join('C:', 'nekko-firewall');
    const appPath = join(root, 'apps', 'desktop');
    const userData = join(root, 'profile');
    const path = windowsDevDaemonPath(appPath, userData);
    expect(path).toBe(windowsDevDaemonPath(appPath, userData.toUpperCase()));
    expect(path).not.toBe(windowsDevDaemonPath(appPath, join(root, 'second-profile')));
    expect(path).not.toBe(windowsDevDaemonPath(join(root, 'other', 'apps', 'desktop'), userData));
  });
});
