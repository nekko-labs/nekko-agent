import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LINUX_TERMINALS, monitorLaunch, monitorProgram } from './monitorTerminal.js';

const feed = join('/data', 'monitor');

describe('opening the Model Server Monitor in a terminal', () => {
  it("runs the installed app's bundled CLI, or the checkout's monitor script, on the app's own Electron", () => {
    expect(monitorProgram({ packaged: true, exePath: '/A/NekkoAgent', resourcesPath: '/A/resources', appPath: '/A/app', feedDir: feed }))
      .toEqual({ exe: '/A/NekkoAgent', args: [join('/A/resources', 'cli', 'nekko-agent-cli.cjs'), 'monitor', '--feed', feed] });
    const dev = monitorProgram({ packaged: false, exePath: '/r/Nekko Agent.exe', appPath: '/r/apps/desktop', feedDir: feed });
    expect(dev.args[0]).toMatch(/apps[\\/]cli[\\/]src[\\/]monitor[\\/]main\.mjs$/);
  });

  it('on Windows, starts a console window on a .cmd that runs Electron as Node', () => {
    const l = monitorLaunch('win32', { exe: 'C:\\Users\\A B\\Nekko Agent\\NekkoAgent.exe', args: ['C:\\x\\cli.cjs', 'monitor', '--feed', 'C:\\d\\monitor'] }, 'C:\\d\\monitor', () => null)!;
    expect(l.file).toMatch(/open-monitor\.cmd$/);
    expect(l.content).toContain('set ELECTRON_RUN_AS_NODE=1');
    expect(l.content).toContain('"C:\\Users\\A B\\Nekko Agent\\NekkoAgent.exe" "C:\\x\\cli.cjs" "monitor" "--feed" "C:\\d\\monitor"');
    expect(l.args.slice(0, 4)).toEqual(['/d', '/c', 'start', '"Nekko Agent Monitor"']);
    expect(l.verbatim).toBe(true);
  });

  it('on macOS, opens Terminal on a .command script', () => {
    const l = monitorLaunch('darwin', { exe: "/Applications/Nekko Agent.app/Contents/MacOS/Nekko Agent", args: ['/x/cli.cjs', 'monitor'] }, '/d', () => null)!;
    expect(l.command).toBe('/usr/bin/open');
    expect(l.args).toEqual(['-a', 'Terminal', join('/d', 'open-monitor.command')]);
    expect(l.content).toContain("ELECTRON_RUN_AS_NODE=1 exec '/Applications/Nekko Agent.app/Contents/MacOS/Nekko Agent' '/x/cli.cjs' 'monitor'");
  });

  it('on Linux, uses the first terminal it finds, and says so when there is none', () => {
    const found = monitorLaunch('linux', { exe: '/opt/n', args: [] }, '/d', (n) => (n === 'gnome-terminal' ? '/usr/bin/gnome-terminal' : null))!;
    expect(found.command).toBe('/usr/bin/gnome-terminal');
    expect(found.args).toEqual(['--', join('/d', 'open-monitor.sh')]);
    expect(LINUX_TERMINALS[0][0]).toBe('x-terminal-emulator');
    expect(monitorLaunch('linux', { exe: '/opt/n', args: [] }, '/d', () => null)).toBeNull();
  });
});
