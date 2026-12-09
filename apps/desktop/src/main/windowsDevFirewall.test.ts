import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { confirmWindowsDevFirewall, windowsDevDaemonPath } from './windowsDevFirewall.js';

const dirs: string[] = [];
function fixture(response: number) {
  const root = mkdtempSync(join(tmpdir(), 'nekko-firewall-'));
  dirs.push(root);
  const ask = vi.fn(async () => ({ response }));
  return { root, opts: { platform: 'win32' as const, packaged: false, devServer: true, daemonOverride: false, appPath: join(root, 'apps', 'desktop'), userData: join(root, 'profile'), ask } };
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('Windows development firewall explanation', () => {
  it('waits for Continue and remembers it only for this checkout and profile', async () => {
    const { root, opts } = fixture(0);
    let answer!: (result: { response: number }) => void;
    opts.ask.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
    const pending = confirmWindowsDevFirewall(opts);
    expect(readdirSync(root)).toEqual([]);
    expect(opts.ask).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Nekko Agent', buttons: ['Continue', 'Quit for now'], defaultId: 1, cancelId: 1,
      detail: expect.stringContaining('Leave Public networks unchecked'),
    }));
    answer({ response: 0 });
    await expect(pending).resolves.toBe(true);
    await expect(confirmWindowsDevFirewall(opts)).resolves.toBe(true);
    expect(opts.ask).toHaveBeenCalledTimes(1);
    await expect(confirmWindowsDevFirewall({ ...opts, appPath: join(root, 'other', 'apps', 'desktop') })).resolves.toBe(true);
    await expect(confirmWindowsDevFirewall({ ...opts, userData: join(root, 'other-profile') })).resolves.toBe(true);
    expect(opts.ask).toHaveBeenCalledTimes(3);
  });

  it('declining (including the cancel button mapping) saves nothing and does not allow launch', async () => {
    const { root, opts } = fixture(1);
    await expect(confirmWindowsDevFirewall(opts)).resolves.toBe(false);
    expect(readdirSync(root)).toEqual([]);
    await expect(confirmWindowsDevFirewall(opts)).resolves.toBe(false);
    expect(opts.ask).toHaveBeenCalledTimes(2);
  });

  it('can launch after explicit Continue even if the marker cannot be saved', async () => {
    const { opts } = fixture(0);
    writeFileSync(opts.userData, 'profile path cannot hold a preference');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(confirmWindowsDevFirewall(opts)).resolves.toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally { warn.mockRestore(); }
  });

  it('does not prompt outside normal Windows dev launches', async () => {
    const { opts } = fixture(1);
    for (const overrides of [{ platform: 'darwin' as const }, { packaged: true }, { devServer: false }, { daemonOverride: true }]) {
      await expect(confirmWindowsDevFirewall({ ...opts, ...overrides })).resolves.toBe(true);
    }
    expect(opts.ask).not.toHaveBeenCalled();
  });

  it('keeps separate runtime paths for separate checkouts or profiles', () => {
    const { root, opts } = fixture(0);
    const path = windowsDevDaemonPath(opts.appPath, opts.userData);
    expect(path).toBe(windowsDevDaemonPath(opts.appPath, opts.userData.toUpperCase()));
    expect(path).not.toBe(windowsDevDaemonPath(opts.appPath, join(root, 'second-profile')));
    expect(path).not.toBe(windowsDevDaemonPath(join(root, 'other', 'apps', 'desktop'), opts.userData));
  });
});
