import { spawn } from 'node:child_process';
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';

/**
 * Open a terminal window running the Model Server Monitor, for the tray's
 * "Open Model Server Monitor". The monitor runs on this app's own Electron as
 * Node (as the bundled CLI does), so it needs no Node or npm on the machine:
 * the installed app runs the bundled CLI's `monitor` command, a source run
 * runs the monitor's script straight from the checkout.
 *
 * A small launcher script goes in the feed folder and the terminal opens
 * that, which keeps paths with spaces out of each terminal's own quoting.
 */

export interface MonitorLaunch {
  /** The launcher script to write, and what goes in it. */
  file: string;
  content: string;
  mode?: number;
  /** How to open a terminal on it. */
  command: string;
  args: string[];
  verbatim?: boolean;
}

/** What the monitor itself is run with. */
export interface MonitorProgram { exe: string; args: string[] }

/** The installed app's bundled CLI, or the source checkout's monitor script. */
export function monitorProgram(opts: { packaged: boolean; exePath: string; resourcesPath?: string; appPath: string; feedDir: string }): MonitorProgram {
  if (opts.packaged && opts.resourcesPath) {
    return { exe: opts.exePath, args: [join(opts.resourcesPath, 'cli', 'nekko-agent-cli.cjs'), 'monitor', '--feed', opts.feedDir] };
  }
  return { exe: opts.exePath, args: [resolve(opts.appPath, '..', 'cli', 'src', 'monitor', 'main.mjs'), '--feed', opts.feedDir] };
}

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const cmdQuote = (s: string) => `"${s.replace(/"/g, '')}"`;

/** Terminals tried on Linux, in order, with how each takes a command to run. */
export const LINUX_TERMINALS: [string, string[]][] = [
  ['x-terminal-emulator', ['-e']],
  ['gnome-terminal', ['--']],
  ['konsole', ['-e']],
  ['xfce4-terminal', ['-x']],
  ['kitty', []],
  ['alacritty', ['-e']],
  ['wezterm', ['start', '--']],
  ['xterm', ['-e']],
];

/**
 * The launcher script and the terminal command for this platform. Pure, so
 * every platform's form is tested anywhere. `which` finds a program on PATH.
 */
export function monitorLaunch(platform: NodeJS.Platform, program: MonitorProgram, feedDir: string, which: (name: string) => string | null): MonitorLaunch | null {
  if (platform === 'win32') {
    const file = join(feedDir, 'open-monitor.cmd');
    const content = [
      '@echo off',
      'rem Opens the Nekko Agent Model Server Monitor. Written by the app each time; edits are lost.',
      'title Nekko Agent Monitor',
      'chcp 65001 >nul',
      'set ELECTRON_RUN_AS_NODE=1',
      [program.exe, ...program.args].map(cmdQuote).join(' '),
      '',
    ].join('\r\n');
    // cmd's `start` opens a new console window (Windows Terminal, when it is the default).
    return { file, content, command: process.env.ComSpec || 'cmd.exe', args: ['/d', '/c', 'start', '"Nekko Agent Monitor"', cmdQuote(file)], verbatim: true };
  }
  const script = ['#!/bin/sh', "printf '\\033]0;Nekko Agent Monitor\\007'", `ELECTRON_RUN_AS_NODE=1 exec ${[program.exe, ...program.args].map(shQuote).join(' ')}`, ''].join('\n');
  if (platform === 'darwin') {
    const file = join(feedDir, 'open-monitor.command');
    return { file, content: script, mode: 0o700, command: '/usr/bin/open', args: ['-a', 'Terminal', file] };
  }
  const file = join(feedDir, 'open-monitor.sh');
  for (const [name, flags] of LINUX_TERMINALS) {
    const path = which(name);
    if (path) return { file, content: script, mode: 0o700, command: path, args: [...flags, file] };
  }
  return null;
}

/** A program's path on PATH, or null. */
export function whichOnPath(name: string, path = process.env.PATH ?? ''): string | null {
  for (const dir of path.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Write the launcher and open the terminal. Throws with a plain reason when it cannot. */
export function openMonitorTerminal(opts: { packaged: boolean; exePath: string; resourcesPath?: string; appPath: string; feedDir: string }): void {
  const program = monitorProgram(opts);
  if (!existsSync(program.args[0])) throw new Error(`The monitor is missing from this copy of Nekko Agent (${program.args[0]}).`);
  const launch = monitorLaunch(process.platform, program, opts.feedDir, (n) => whichOnPath(n));
  if (!launch) throw new Error('No terminal app was found to open the monitor in. Run `nekko-agent monitor` in a terminal instead.');
  writeFileSync(launch.file, launch.content, { mode: launch.mode ?? 0o600 });
  if (launch.mode) { try { chmodSync(launch.file, launch.mode); } catch { /* best effort */ } }
  const child = spawn(launch.command, launch.args, {
    detached: true,
    stdio: 'ignore',
    windowsVerbatimArguments: launch.verbatim,
    // The monitor sets ELECTRON_RUN_AS_NODE itself; nothing of this process's own run leaks in.
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
  });
  child.on('error', () => { /* reported by the terminal not appearing; the tray stays usable */ });
  child.unref();
}
