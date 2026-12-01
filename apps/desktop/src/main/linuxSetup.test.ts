import { describe, expect, it } from 'vitest';
import { installedAppImage, shouldHandOver } from './linuxSetup.js';

const home = '/home/kai';
const base = { platform: 'linux' as const, packaged: true, argv: ['/tmp/.mount_x/nekko-agent'], home };

describe('installedAppImage', () => {
  it('lives in the data folder', () => {
    expect(installedAppImage({}, home)).toBe('/home/kai/.local/share/nekko-agent/NekkoAgent.AppImage');
    expect(installedAppImage({ XDG_DATA_HOME: '/data' }, home)).toBe('/data/nekko-agent/NekkoAgent.AppImage');
  });
});

describe('shouldHandOver', () => {
  it('hands a first run from Downloads to the installer card', () => {
    expect(shouldHandOver({ ...base, env: { APPIMAGE: '/home/kai/Downloads/NekkoAgent-0.11.1000-x86_64.AppImage' } })).toBe(true);
    // The AppImage launcher's own flag does not count as something to open.
    expect(shouldHandOver({ ...base, argv: [...base.argv, '--no-sandbox'], env: { APPIMAGE: '/home/kai/Downloads/NekkoAgent.AppImage' } })).toBe(true);
  });

  it('runs the installed copy as it is', () => {
    expect(shouldHandOver({ ...base, env: { APPIMAGE: '/home/kai/.local/share/nekko-agent/NekkoAgent.AppImage' } })).toBe(false);
  });

  it('leaves everything else alone', () => {
    const env = { APPIMAGE: '/home/kai/Downloads/NekkoAgent.AppImage' };
    expect(shouldHandOver({ ...base, env, platform: 'darwin' })).toBe(false);
    expect(shouldHandOver({ ...base, env, packaged: false })).toBe(false);
    expect(shouldHandOver({ ...base, env: {} })).toBe(false);
    expect(shouldHandOver({ ...base, env: { ...env, NEKKO_NO_INTEGRATE: '1' } })).toBe(false);
    expect(shouldHandOver({ ...base, env, argv: [...base.argv, 'nekko-agent://hypergate/connect'] })).toBe(false);
  });
});
