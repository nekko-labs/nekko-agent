import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';
import { windowsAppDetails, windowsAppId } from './appIdentity.js';

describe('the Windows taskbar identity', () => {
  it('is the ID the installer writes on its shortcuts', () => {
    const builder = readFileSync(new URL('../../electron-builder.yml', import.meta.url), 'utf8');
    expect(windowsAppId(true)).toBe(builder.match(/^appId: (\S+)/m)?.[1]);
  });

  it('keeps a dev run apart from the installed app', () => {
    expect(windowsAppId(false)).not.toBe(windowsAppId(true));
  });

  it('takes the icon from the executable and quotes a path with spaces', () => {
    const exe = 'C:\\Apps\\Nekko Agent.exe';
    expect(windowsAppDetails(true, exe)).toMatchObject({ appId: windowsAppId(true), appIconPath: exe, appIconIndex: 0, relaunchCommand: `"${exe}"` });
  });

  it('is set before anything can open a window or a notification', () => {
    const main = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    expect(main.indexOf('app.setAppUserModelId(')).toBeGreaterThan(0);
    expect(main.indexOf('app.setAppUserModelId(')).toBeLessThan(main.indexOf('app.whenReady('));
  });
});
