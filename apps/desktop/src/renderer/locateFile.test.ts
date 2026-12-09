import { describe, expect, it } from 'vitest';
import type { LocatedFile } from '@nekko-agent/shared';
import { fileListed, locateFile, locateMovedFile, resetLocateCache, type ListDir } from './locateFile.js';

/** A pretend disk: folder to the names in it (a name ending in / is a folder). */
function disk(tree: Record<string, string[]>): ListDir {
  return async (path) => {
    const at = path.replaceAll('\\', '/').replace(/\/+$/, '');
    const names = tree[at];
    if (!names) throw new Error('ENOENT');
    return names.map((n) => ({ name: n.replace(/\/$/, ''), path: `${at}/${n.replace(/\/$/, '')}`, dir: n.endsWith('/') }));
  };
}

const code = disk({
  'C:/code': ['nekko-agent/', 'floop/', 'notes.md'],
  'C:/code/nekko-agent': ['nekko-designs/', 'apps/', '.worktrees/'],
  'C:/code/nekko-agent/nekko-designs': ['cloud-welcome-walkthrough-design-v3.html', 'older/'],
  'C:/code/nekko-agent/nekko-designs/older': ['models-page-design.html'],
  'C:/code/nekko-agent/.worktrees': ['live/'],
  'C:/code/nekko-agent/.worktrees/live/nekko-designs': ['wip-design.html'],
  'C:/code/floop': ['nekko-designs/'],
  'C:/code/floop/nekko-designs': ['board-design.html'],
});

describe('finding a file that is not where its link says (#3210)', () => {
  it('knows whether a folder lists a file, and treats a folder that is gone as not listing it', async () => {
    expect(await fileListed('C:/code/nekko-agent/nekko-designs/cloud-welcome-walkthrough-design-v3.html', code)).toBe(true);
    expect(await fileListed('C:\\code\\nekko-agent\\nekko-designs\\CLOUD-welcome-walkthrough-design-v3.html', code)).toBe(true);
    expect(await fileListed('C:/code/cloud-welcome-walkthrough-design-v3.html', code)).toBe(false);
    expect(await fileListed('C:/code/nekko-agent/.worktrees/gone/nekko-designs/a.html', code)).toBe(false);
    expect(await fileListed('loose.html', code)).toBeNull();
  });

  it('finds a design named by its bare name in a project one level inside the chat folder', async () => {
    expect(await locateMovedFile('C:/code/cloud-welcome-walkthrough-design-v3.html', code)).toBe('C:/code/nekko-agent/nekko-designs/cloud-welcome-walkthrough-design-v3.html');
    expect(await locateMovedFile('C:/code/models-page-design.html', code)).toBe('C:/code/nekko-agent/nekko-designs/older/models-page-design.html');
    expect(await locateMovedFile('C:/code/board-design.html', code)).toBe('C:/code/floop/nekko-designs/board-design.html');
  });

  it('follows a file from a removed worktree to the main checkout, or to its designs folder', async () => {
    expect(await locateMovedFile('C:/code/nekko-agent/.worktrees/gone/nekko-designs/cloud-welcome-walkthrough-design-v3.html', code))
      .toBe('C:/code/nekko-agent/nekko-designs/cloud-welcome-walkthrough-design-v3.html');
    // A copy that was renamed into a subfolder of the main designs folder is still found by name.
    expect(await locateMovedFile('C:/code/nekko-agent/.worktrees/gone/nekko-designs/models-page-design.html', code))
      .toBe('C:/code/nekko-agent/nekko-designs/older/models-page-design.html');
  });

  it('finds nothing for a file that is nowhere, and never looks up source files by name', async () => {
    expect(await locateMovedFile('C:/code/never-made-design.html', code)).toBeNull();
    expect(await locateMovedFile('C:/code/notes-elsewhere.ts', code)).toBeNull();
  });
});

describe('the whole chain for a file a link names (#4465)', () => {
  const gone = 'C:/code/nekko-designs/billing-storyboards-design.html';
  const fromGit: LocatedFile = {
    found: true, source: 'git', path: 'C:/data/linked-files/ab12/cd34/nekko-designs/billing-storyboards-design.html',
    label: 'From origin/main, not in this folder yet', readOnly: true, ref: 'origin/main', commit: 'cd34',
  };
  const nowhere = (repos: number): LocatedFile => ({ found: false, checked: { repos, worktrees: 1, refs: 2 } });

  it('a listing hit wins and never asks the engine', async () => {
    resetLocateCache();
    let asked = 0;
    const out = await locateFile('C:/code/cloud-welcome-walkthrough-design-v3.html', code, async () => { asked++; return nowhere(1); });
    expect(out).toEqual({ found: { path: 'C:/code/nekko-agent/nekko-designs/cloud-welcome-walkthrough-design-v3.html', from: null, readOnly: false, source: 'listing' } });
    expect(asked).toBe(0);
  });

  it('asks the engine after the listings, as a made file, with forward slashes', async () => {
    resetLocateCache();
    const seen: Array<{ path: string; made: boolean }> = [];
    const out = await locateFile('C:\\code\\nekko-designs\\billing-storyboards-design.html', code, async (r) => { seen.push(r); return fromGit; });
    expect(seen).toEqual([{ path: gone, made: true }]);
    expect(out).toEqual({ found: { path: fromGit.found && fromGit.path, from: 'From origin/main, not in this folder yet', readOnly: true, source: 'git' } });
    await locateFile('C:/code/notes.txt', code, async (r) => { seen.push(r); return nowhere(1); });
    expect(seen[1]).toEqual({ path: 'C:/code/notes.txt', made: false });
  });

  it('remembers a found file for the run and a miss for a minute, asking the engine once', async () => {
    resetLocateCache();
    let asked = 0;
    const engine = async () => { asked++; return fromGit; };
    await locateFile(gone, code, engine, 1000);
    await locateFile(gone.toUpperCase().replace('C:', 'c:'), code, engine, 10 * 60_000);
    expect(asked).toBe(1);
    resetLocateCache();
    let misses = 0;
    const miss = async () => { misses++; return nowhere(1); };
    await locateFile(gone, code, miss, 0);
    await locateFile(gone, code, miss, 30_000);
    expect(misses).toBe(1);
    await locateFile(gone, code, miss, 61_000);
    expect(misses).toBe(2);
  });

  it('says what was checked, truthfully, when nothing is found', async () => {
    resetLocateCache();
    const some = await locateFile(gone, code, async () => nowhere(1));
    expect(some).toEqual({ found: null, notFound: { checked: "Checked this folder and the designs folders nearby, the repo's other worktrees and its git history." } });
    resetLocateCache();
    const none = await locateFile(gone, code, async () => nowhere(0));
    expect(none).toMatchObject({ notFound: { checked: expect.stringContaining('not in a git repo') } });
    resetLocateCache();
    const big = await locateFile(gone, code, async () => ({ found: false, checked: { repos: 1, worktrees: 0, refs: 1 }, tooLarge: { ref: 'origin/main', bytes: 9 * 1024 * 1024, limit: 8 * 1024 * 1024 } }));
    expect(big).toMatchObject({ notFound: { checked: 'It is in git (origin/main) but too large to open here (9 MB).' } });
    resetLocateCache();
    const noEngine = await locateFile(gone, code);
    expect(noEngine).toEqual({ found: null, notFound: { checked: 'Checked this folder and the designs folders nearby.' } });
    resetLocateCache();
    const broke = await locateFile(gone, code, async () => { throw new Error('engine down'); });
    expect(broke).toMatchObject({ found: null });
  });
});
