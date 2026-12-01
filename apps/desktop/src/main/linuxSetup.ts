/**
 * Linux: the AppImage's first run from wherever it was downloaded hands over
 * to the installer card (crates/nekko-setup, design frames 08 and 09), which
 * moves the AppImage to ~/.local/share/nekko-agent, adds it to the app menu
 * and opens the installed copy. Every launch after that runs from there and
 * skips this.
 *
 * NEKKO_NO_INTEGRATE=1 runs an AppImage in place, as before.
 */
import { spawn } from 'child_process';
import { chmodSync, copyFileSync, existsSync, mkdtempSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { join } from 'path';
// Linux paths, whatever the tests run on.
import { join as posixJoin, resolve as posixResolve } from 'path/posix';

/** Where the card puts the AppImage (crates/nekko-setup/src/linux.rs). */
export function installedAppImage(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const data = env.XDG_DATA_HOME ? env.XDG_DATA_HOME : posixJoin(home, '.local', 'share');
  return posixJoin(data, 'nekko-agent', 'NekkoAgent.AppImage');
}

/** Whether this launch is an AppImage's first run outside its installed place. */
export function shouldHandOver(opts: { platform: NodeJS.Platform; packaged: boolean; env: NodeJS.ProcessEnv; argv: readonly string[]; home?: string }): boolean {
  const { platform, packaged, env, argv } = opts;
  if (platform !== 'linux' || !packaged || !env.APPIMAGE || env.NEKKO_NO_INTEGRATE) return false;
  // A launch with something to open (a nekko-agent:// link, a file) was asked
  // for on purpose: run it. Flags don't count: the AppImage's own launcher adds
  // --no-sandbox where the system blocks Chromium's sandbox.
  if (argv.slice(1).some((a) => a.length > 0 && !a.startsWith('-'))) return false;
  return posixResolve(env.APPIMAGE) !== posixResolve(installedAppImage(env, opts.home));
}

/**
 * Starts the card and returns true; the caller then quits. The card runs from
 * a copy in the temporary folder, because this AppImage's mount (where the
 * bundled binary lives) goes away when this process exits.
 */
export function handOverToInstaller(resourcesPath: string, appImage: string): boolean {
  const bundled = join(resourcesPath, 'bin', 'nekko-setup');
  if (!existsSync(bundled)) return false;
  try {
    const copy = join(mkdtempSync(join(tmpdir(), 'nekko-setup-')), 'nekko-setup');
    copyFileSync(bundled, copy);
    chmodSync(copy, 0o755);
    const child = spawn(copy, ['--appimage', appImage], { detached: true, stdio: 'ignore' });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
