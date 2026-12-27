import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, sep } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Windows refuses to rename a file or folder while a program holds it, or
// anything inside it, open. Other systems allow it, so the rule is simulated:
// `open` holds what the running browser has open.
const open = vi.hoisted(() => new Set<string>());
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      if ([...open].some((held) => held === from || held.startsWith(`${from}${sep}`))) {
        throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: 'EPERM' });
      }
      return fs.renameSync(from, to);
    },
  };
});

const { preservePackagedProfile, useStagingProfile } = await import('./appIdentity.js');
const { clearStagingProfile, planProfileMove, runProfileMove, stagingProfileDir } = await import('./profileMove.js');

let home: string, dataDir: string, old: string;
let places: { previousProfile: string; appData: string };

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'nekko-profile-move-')));
  dataDir = join(home, '.nekko', 'nekko-agent');
  old = join(home, '.nekko-agent');
  places = { previousProfile: join(home, 'appdata', 'Nekko Agent'), appData: join(home, 'appdata') };
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('APPDATA', places.appData);
  vi.stubEnv('XDG_CONFIG_HOME', places.appData);
  for (const name of ['NEKKO_DATA_DIR', 'NEKKO_MIGRATE_DATA', 'NEKKO_MIGRATE_FROM']) vi.stubEnv(name, undefined);
});
afterEach(() => { open.clear(); vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

const put = (path: string, body: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); };
const read = (path: string) => readFileSync(path, 'utf8');

function seedOld(root = old) {
  put(join(root, 'settings.json'), '{"theme":"dusk"}');
  put(join(root, 'sessions', 's_1.json'), '{"title":"kept"}');
  put(join(root, 'desktop', 'Local Storage', 'leveldb', 'LOG'), 'old layout');
  put(join(root, 'desktop', 'Network', 'Cookies'), 'old cookies');
}

/** What Chromium does with its profile folder once Electron is ready: creates these and keeps them open. */
function startBrowser(profile: string) {
  for (const file of [join('Local Storage', 'leveldb', 'LOG'), join('Network', 'Cookies')]) {
    if (!existsSync(join(profile, file))) put(join(profile, file), 'fresh');
    open.add(join(profile, file));
  }
}

/** One launch of the app, in index.ts's order. Its handles close when it ends. */
function launch(over: { pick?: number | null } = {}) {
  let profile = '';
  const app = { isPackaged: true, getPath: () => '', setPath: (name: string, path: string) => { if (name === 'userData') profile = path; } };
  const choose = vi.fn(() => (over.pick === undefined ? 0 : over.pick));
  const fail = vi.fn();
  const move = planProfileMove(places);
  if (move) useStagingProfile(app); else { preservePackagedProfile(app); clearStagingProfile(); }
  startBrowser(profile);
  const moved = move ? runProfileMove(move, places, { choose, fail }) : false;
  open.clear();
  return { move, moved, profile, choose, fail };
}

describe('moving an older profile in at launch', () => {
  it('finishes although Windows locks the running browser\'s files, and the next launch opens the moved profile', () => {
    seedOld();
    const first = launch();
    expect(first.fail).not.toHaveBeenCalled();
    expect(first.moved).toBe(true);
    expect(first.profile).toBe(stagingProfileDir(dataDir));
    expect(read(join(dataDir, 'settings.json'))).toContain('dusk');
    expect(read(join(dataDir, 'sessions', 's_1.json'))).toContain('kept');

    const second = launch();
    expect(second.move).toBeNull();
    expect(second.choose).not.toHaveBeenCalled();
    expect(second.profile).toBe(join(dataDir, 'desktop'));
    expect(read(join(second.profile, 'Local Storage', 'leveldb', 'LOG'))).toBe('old layout');
    expect(read(join(second.profile, 'Network', 'Cookies'))).toBe('old cookies');
    expect(existsSync(stagingProfileDir(dataDir))).toBe(false);
  });

  it('finishes a move an earlier version left half done, keeping the files that version created', () => {
    seedOld();
    // That version ran its browser inside the destination, so its own folders were locked.
    const profile = join(dataDir, 'desktop');
    startBrowser(profile);
    const fail = vi.fn();
    expect(runProfileMove(planProfileMove(places)!, places, { choose: () => 0, fail })).toBe(false);
    expect(fail.mock.calls[0][1]).toMatch(/is in use by another program/);
    expect(existsSync(join(dataDir, 'settings.json'))).toBe(true);
    expect(read(join(old, 'desktop', 'Network', 'Cookies'))).toBe('old cookies');
    open.clear();

    const next = launch();
    expect(next.move?.sources).toEqual([old]);
    expect(next.moved).toBe(true);
    expect(read(join(profile, 'Local Storage', 'leveldb', 'LOG'))).toBe('old layout');
    expect(read(join(profile, 'Network', 'Cookies'))).toBe('old cookies');
    expect(launch().move).toBeNull();
  });

  it('keeps everything when the old app still has a file open, and resumes at the next launch', () => {
    seedOld();
    open.add(join(old, 'sessions', 's_1.json'));
    const stopped = launch();
    expect(stopped.moved).toBe(false);
    expect(stopped.fail.mock.calls[0][1]).toMatch(/sessions .* is in use by another program/);
    expect(read(join(old, 'sessions', 's_1.json'))).toContain('kept');

    expect(launch().moved).toBe(true);
    expect(read(join(dataDir, 'sessions', 's_1.json'))).toContain('kept');
    expect(read(join(dataDir, 'settings.json'))).toContain('dusk');
  });

  it('moves the older AppData profile together with the browser profile around it', () => {
    seedOld(join(places.previousProfile, 'nekko-agent'));
    put(join(places.previousProfile, 'Session Storage', 'LOG'), 'old tabs');
    expect(launch().moved).toBe(true);
    expect(read(join(dataDir, 'desktop', 'Session Storage', 'LOG'))).toBe('old tabs');
    expect(launch().move).toBeNull();
  });

  it('changes nothing in either folder when cancelled, and asks again', () => {
    seedOld();
    expect(launch({ pick: null }).moved).toBe(false);
    expect(existsSync(dataDir)).toBe(false);
    expect(read(join(old, 'settings.json'))).toContain('dusk');
    expect(launch({ pick: null }).choose).toHaveBeenCalledTimes(1);
  });

  it('moves without asking when the environment confirmed it', () => {
    seedOld();
    vi.stubEnv('NEKKO_MIGRATE_DATA', '1');
    const first = launch();
    expect(first.moved).toBe(true);
    expect(first.choose).not.toHaveBeenCalled();
    expect(launch().move).toBeNull();
  });
});

describe('planProfileMove', () => {
  it('has nothing to do on a fresh install, with data already in place, or with the folder set explicitly', () => {
    expect(planProfileMove(places)).toBeNull();
    seedOld();
    vi.stubEnv('NEKKO_DATA_DIR', join(home, 'custom'));
    expect(planProfileMove(places)).toBeNull();
    vi.stubEnv('NEKKO_DATA_DIR', undefined);
    put(join(dataDir, 'settings.json'), '{}');
    expect(planProfileMove(places)).toBeNull();
  });

  it('never repeats a completed move, so the restart cannot loop', () => {
    seedOld();
    put(join(dataDir, 'migration.json'), JSON.stringify({ from: old, to: dataDir, phase: 'complete' }));
    expect(planProfileMove(places)).toBeNull();
  });

  it('stops with an explanation, moving nothing, when the record of an earlier move is damaged', () => {
    seedOld();
    put(join(dataDir, 'migration.json'), '{"from":');
    const r = launch();
    expect(r.moved).toBe(false);
    expect(r.choose).not.toHaveBeenCalled();
    expect(r.fail.mock.calls[0][1]).toContain('could not be read');
    expect(read(join(old, 'settings.json'))).toContain('dusk');
  });
});
