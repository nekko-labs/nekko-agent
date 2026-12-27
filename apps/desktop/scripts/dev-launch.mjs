import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
// Keep the downloaded runtime untouched: other worktrees may be using it.
import { createRequire } from 'node:module';
import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync, spawn, execFile, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { classifyDevLine } from './dev-log.mjs';
// The Model Server Monitor's screen, shared with `nekko-agent monitor` (plain JS, imported from source).
import { startMonitor } from '../../cli/src/monitor/app.mjs';
import { monitorSettingsFile } from '../../cli/src/monitor/main.mjs';
import { devSigningIdentity } from './dev-signing.cjs';
const require = createRequire(import.meta.url);
if (process.env.ELECTRON_RUN_AS_NODE) throw new Error('Unset ELECTRON_RUN_AS_NODE before launching Nekko Agent');
const env = { ...process.env, NEKKO_DEV_OWNER: randomUUID() };
// The app quits itself cleanly when this file appears (see devLaunchProcess.ts).
const stopFile = join(tmpdir(), `nekko-dev-stop-${env.NEKKO_DEV_OWNER}`);
env.NEKKO_DEV_STOP_FILE = stopFile;
let ownedCache;
/**
 * The cached runtime bakes the app icon in, so its ready marker records which
 * icon it was built from: a new logo rebuilds the copy instead of the taskbar
 * or Dock keeping the old one.
 */
export function runtimeStamp(iconPath, kind) {
  return `${kind} icon-${createHash('sha256').update(readFileSync(iconPath)).digest('hex').slice(0, 16)}`;
}
/** Whether a cached runtime's ready marker matches the stamp it would be built with now. */
export function runtimeIsCurrent(readyPath, stamp) {
  try { return readFileSync(readyPath, 'utf8') === stamp; } catch { return false; }
}
export function prepareMacBundle() {
  // electron may download its binary on require; plain imports must stay inert.
  const electron = require('electron');

  const cache = resolve('.dev-runtime', require('electron/package.json').version);
  const bundle = join(cache, 'Nekko Agent.app');
  const ready = join(cache, 'ready-v2');
  // macOS pins Screen Recording and its other privacy grants to the app's
  // designated requirement. Ad-hoc, that is the binary's hash, so every rebuild
  // (an Electron upgrade, a new icon) voids the grant while System Settings
  // still shows it on. Signed with the development identity (dev-signing.cjs),
  // it names the bundle id and certificate, and the grant survives rebuilds.
  // The identity is in the stamp, so a newly created one re-signs once.
  const identity = devSigningIdentity();
  const icon = resolve('build/icon-mac.png');
  const stamp = runtimeStamp(icon, identity ? `signed-${identity}` : 'signed');
  if (!runtimeIsCurrent(ready, stamp)) {
    rmSync(cache, { recursive: true, force: true });
    mkdirSync(cache, { recursive: true });
    cpSync(resolve(dirname(electron), '../..'), bundle, { recursive: true, verbatimSymlinks: true });
    const iconset = join(cache, 'Nekko Agent.iconset');
    mkdirSync(iconset, { recursive: true });
    for (const size of [16, 32, 128, 256, 512]) for (const scale of [1, 2]) {
      const target = join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`);
      if (spawnSync('/usr/bin/sips', ['-z', String(size * scale), String(size * scale), icon, '--out', target]).status !== 0) throw Error('Could not prepare development icon');
    }
    if (spawnSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', join(bundle, 'Contents/Resources/Nekko Agent.icns')]).status !== 0) throw Error('Could not build development icon');
    const plist = join(bundle, 'Contents/Info.plist');
    for (const [key, value] of Object.entries({ CFBundleName: 'Nekko Agent', CFBundleDisplayName: 'Nekko Agent', CFBundleIdentifier: 'com.nekkoagent.desktop.dev', CFBundleIconFile: 'Nekko Agent.icns', NSMicrophoneUsageDescription: 'Nekko Agent uses the microphone for dictation.', NSCameraUsageDescription: 'Nekko Agent uses the camera only when you choose to share it.', NSLocalNetworkUsageDescription: 'Nekko Agent finds your phones and computers on the same network, and reaches the models and servers you run there.' })) {
      const result = spawnSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, plist]);
      if (result.status !== 0 && spawnSync('/usr/libexec/PlistBuddy', ['-c', `Add :${key} string ${value}`, plist]).status !== 0) throw new Error('Could not set development bundle identity: ' + key);
    }
    const sign = (id) => spawnSync('/usr/bin/codesign', ['--force', '--deep', '--timestamp=none', '--sign', id, bundle], { stdio: 'inherit' }).status === 0;
    const signedAs = identity && sign(identity);
    if (!signedAs) {
      console.warn(identity
        ? `[nekko] codesign with "${identity}" failed: the dev runtime is ad-hoc signed, so macOS forgets its Screen Recording grant whenever it is rebuilt.`
        : '[nekko] The dev runtime is ad-hoc signed, so macOS forgets its Screen Recording grant whenever it is rebuilt. Run apps/desktop/scripts/dev-signing-identity.sh once to keep it (docs/signing.md, "Development builds").');
      if (!sign('-')) throw new Error('Could not sign development bundle');
    }
    writeFileSync(ready, stamp);
  }
  // LaunchServices makes the app, not the terminal, the responsible process.
  const launcher = join(cache, 'launch.cjs');
  const wrapper = resolve('scripts/dev-launch-wrapper.cjs');
  writeFileSync(launcher, `#!/usr/bin/env node\nrequire(${JSON.stringify(wrapper)}).launch(${JSON.stringify(bundle)},${JSON.stringify(cache)});\n`, { mode: 0o755 });
  return { launcher, bundle, cache };
}
/**
 * Windows names a process after its executable's version info and draws its
 * taskbar button from the executable's icon, so a dev run of the stock
 * electron.exe shows up as "Electron" with Electron's logo. Copy the runtime
 * once per Electron version as "Nekko Agent.exe" carrying the app's icon and
 * name (the download itself stays untouched for other worktrees).
 */
export async function prepareWindowsRuntime() {
  const electron = require('electron');
  const version = require('electron/package.json').version;
  const cache = resolve('.dev-runtime', `${version}-win`);
  const exe = join(cache, 'Nekko Agent.exe');
  const ready = join(cache, 'ready-v1');
  const stamp = runtimeStamp(resolve('build/icon.ico'), 'patched');
  if (runtimeIsCurrent(ready, stamp) && existsSync(exe)) return installRuntimeApp(cache, exe);
  rmSync(cache, { recursive: true, force: true });
  mkdirSync(cache, { recursive: true });
  const dist = dirname(electron);
  cpSync(dist, cache, { recursive: true, filter: (src) => resolve(src) !== resolve(dist, 'electron.exe') });
  const ResEdit = await import('resedit');
  const pe = ResEdit.NtExecutable.from(readFileSync(electron), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(pe);
  const group = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries)[0];
  const icon = ResEdit.Data.IconFile.from(readFileSync(resolve('build/icon.ico')));
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, group?.id ?? 1, group?.lang ?? 1033, icon.icons.map((i) => i.data));
  for (const info of ResEdit.Resource.VersionInfo.fromEntries(res.entries)) {
    for (const lang of info.getAllLanguagesForStringValues()) {
      info.setStringValues(lang, { FileDescription: 'Nekko Agent', ProductName: 'Nekko Agent', InternalName: 'Nekko Agent', OriginalFilename: 'Nekko Agent.exe', CompanyName: 'Nekko Labs' });
    }
    info.outputToResourceEntries(res.entries);
  }
  res.outputResource(pe);
  writeFileSync(exe, Buffer.from(pe.generate()));
  writeFileSync(ready, stamp);
  return installRuntimeApp(cache, exe);
}

/**
 * Give the runtime an app of its own so a launch without an app path (a
 * notification click, its Start Menu entry) reopens Nekko Agent rather than
 * Electron's empty default window. See scripts/dev-runtime-app.cjs. Rewritten
 * on every run so it follows the launcher and this checkout's path.
 */
function installRuntimeApp(cache, exe) {
  const dir = join(cache, 'resources', 'app');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'nekko-agent-dev-runtime', productName: 'Nekko Agent', private: true, main: 'index.cjs' }));
  writeFileSync(join(dir, 'target.json'), JSON.stringify({ appDir: resolve('.') }));
  cpSync(resolve('scripts/dev-runtime-app.cjs'), join(dir, 'index.cjs'));
  return exe;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
if (process.platform === 'darwin') { const prepared = prepareMacBundle(); env.ELECTRON_EXEC_PATH = prepared.launcher; ownedCache = prepared.cache; }
if (process.platform === 'win32') {
  // A branded copy is cosmetic: if it cannot be made, run the stock runtime.
  try { env.ELECTRON_EXEC_PATH = await prepareWindowsRuntime(); }
  catch (e) { console.warn(`[nekko] Running as electron.exe (could not brand the dev runtime: ${e instanceof Error ? e.message : e})`); }
}
// The monitor feed: the app's main process writes its heartbeat, models,
// connections and tagged logs here while this launcher watches (monitorFeed.ts).
// A folder of this launch's own, so two checkouts never read each other's.
const monitorDir = mkdtempSync(join(tmpdir(), 'nekko-dev-monitor-'));
env.NEKKO_MONITOR_DIR = monitorDir;
const cli = resolve(dirname(require.resolve('electron-vite')), '../bin/electron-vite.js');
// In a terminal the launcher keeps the keyboard for its keys; electron-vite
// and the app don't read stdin. Elsewhere (CI, an IDE task) nothing changes.
const keys = process.stdin.isTTY;
// The Model Server Monitor's screen: the art, the box with what is running,
// and the children's output as tagged logs under it. Only in an interactive
// terminal, and not with NEKKO_DEV_STATUS=off (plain logs, as before).
const screen = keys && process.stdout.isTTY && process.env.NEKKO_DEV_STATUS !== 'off';
const child = spawn(process.execPath, [cli, process.argv[2] || 'dev'], {
  env,
  stdio: screen ? ['ignore', 'pipe', 'pipe'] : keys ? ['ignore', 'inherit', 'inherit'] : 'inherit',
  // Its own process group off Windows, so a forced stop reaches every child.
  detached: process.platform !== 'win32',
});
let stopping = false;
let restarting = false;
/** @type {ReturnType<typeof startMonitor> | null} */
let monitor = null;
/** The launcher's own words: into the monitor's log, or the terminal without one. */
const say = (text, level = 'info') => { if (monitor) monitor.log('nekko', text, level); else console.log(`[nekko] ${text}`); };
if (screen) {
  monitor = startMonitor({
    dir: monitorDir,
    mode: 'dev',
    settingsFile: monitorSettingsFile(),
    onStop: () => { restarting = false; stop(); },
    onRestart: () => { if (!stopping) { restarting = true; stop(); } },
    onUpdate: () => update(),
  });
  // Children's output, a line at a time, tagged; start-up chatter is left out.
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on('line', (line) => {
      const entry = classifyDevLine(line);
      if (entry) monitor?.log(entry.tag, entry.text, entry.level);
    });
  }
}
const cleanup = () => {
  const last = monitor?.close() ?? [];
  monitor = null;
  // The monitor drew on the alternate screen: leave the last lines behind in the terminal.
  for (const e of last) console.log(`${new Date(e.at).toTimeString().slice(0, 8)} [${e.sub ? `${e.tag}:${e.sub}` : e.tag}] ${e.text}`);
  try { rmSync(stopFile, { force: true }); } catch {}
  try { rmSync(monitorDir, { recursive: true, force: true }); } catch {}
  if (keys && !screen) try { process.stdin.setRawMode(false); } catch {}
};
child.on('exit', code => {
  cleanup();
  if (restarting) {
    // The whole of `npm run dev` again, so a pull's new dependencies, engine
    // and main process are all picked up, in this same terminal.
    // shortcut: each restart nests one more idle launcher process; re-exec in place if that ever matters.
    process.stdin.pause();
    console.log('[nekko] Restarting with what is on disk...');
    process.exit(spawnSync('npm', ['run', 'dev'], { cwd: resolve('../..'), stdio: 'inherit', shell: process.platform === 'win32' }).status ?? 1);
  }
  process.exit(stopping ? 0 : code ?? 1);
});

/** End electron-vite, Electron, the engine and anything they started. */
const killTree = () => {
  if (child.exitCode !== null) return;
  if (process.platform === 'win32') { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} }
  else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
};

const STOP_GRACE_MS = 10_000;
/**
 * A clean stop asks the app to quit the normal way (it stops the engine and
 * its model servers first); electron-vite exits with it. Whatever is still
 * running after the grace period, or on a second request, is killed with its
 * whole process tree.
 */
function stop() {
  if (stopping) { say('Forcing stop.', 'warn'); killTree(); return; }
  stopping = true;
  monitor?.stopping();
  say('Stopping Nekko Agent cleanly... (press again to force)');
  writeFileSync(stopFile, 'stop');
  const stopOwned = () => {
    if (ownedCache) for (const name of readdirSync(ownedCache).filter(n => /^launch-.*\.json$/.test(n))) {
      try { const receipt = JSON.parse(readFileSync(join(ownedCache, name), 'utf8')); if (receipt.owner === env.NEKKO_DEV_OWNER && Number.isInteger(receipt.pid) && receipt.pid > 0) process.kill(receipt.pid, 'SIGTERM'); } catch {}
    }
  };
  stopOwned();
  // Catch a launch that was still registering when shutdown arrived.
  const timer = setInterval(stopOwned, 100);
  setTimeout(() => { clearInterval(timer); say('Still running; forcing stop.', 'warn'); killTree(); }, STOP_GRACE_MS).unref();
}

/**
 * u: pull the latest (merging, never rebasing or discarding local work), then
 * the same clean restart as r: installs, rebuilds and relaunches the engine
 * and Electron with what was pulled.
 */
let pulling = false;
function update() {
  if (stopping || pulling) return;
  pulling = true;
  say('Pulling the latest...');
  monitor?.say('Pulling the latest...');
  // Not spawnSync: the screen keeps drawing while git works.
  execFile('git', ['pull', '--no-rebase', '--no-edit'], { cwd: resolve('../..'), encoding: 'utf8' }, (error, stdout, stderr) => {
    pulling = false;
    for (const line of `${stdout ?? ''}${stderr ?? ''}`.split('\n')) if (line.trim()) say(line.trim(), error ? 'error' : 'info');
    if (error) { say('git pull failed: Nekko Agent keeps running what it has. Fix the checkout, then press u again.', 'error'); return; }
    if (/Already up to date/i.test(stdout ?? '')) { say('Already up to date: nothing to restart for.'); return; }
    say('Pulled: restarting with what is on disk.');
    restarting = true;
    stop();
  });
}
process.on('SIGINT', () => { restarting = false; stop(); });
process.on('SIGTERM', () => { restarting = false; stop(); });
process.on('exit', () => { cleanup(); killTree(); });

if (keys && !screen) {
  // Raw mode: Ctrl+C arrives as a key here rather than as a signal.
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('data', (data) => {
    const key = data.toString();
    if (key.toLowerCase() === 'r' && !stopping) { restarting = true; stop(); }
    else if (key.toLowerCase() === 'u' && !stopping) update();
    else if (key === '\r' || key === '\n' || key.toLowerCase() === 'q' || key === '\x03') { restarting = false; stop(); }
  });
  console.log('[nekko] Press Enter or q to stop Nekko Agent cleanly (twice to force), r to restart, u to pull the latest and restart.');
}
}