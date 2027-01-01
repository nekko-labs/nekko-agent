import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { desktopVersion } from './appVersion.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'nekko-version-'));
  dirs.push(dir);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-b', 'main');
  git('config', 'user.name', 'Version test');
  git('config', 'user.email', 'version@example.invalid');
  git('commit', '--allow-empty', '-m', 'initial');
  const read = () => desktopVersion({ isPackaged: false, version: '0.8.2', appPath: dir });
  return { dir, git, read };
}

describe('desktop build identity', () => {
  it('shares one resolved identity with the engine and the monitor feed (npm run dev and the Model Server Monitor)', () => {
    const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    expect(source).toContain('const appVersion = desktopVersion({ isPackaged: app.isPackaged, version: app.getVersion(), appPath: app.getAppPath() });');
    expect(source.match(/version: appVersion/g)).toHaveLength(2);
    expect(source).toContain('info: { version: appVersion,');
    expect(source.match(/app\.getVersion\(\)/g)).toHaveLength(1);
  });
  it('keeps the stamped installer version without requiring Git', () => {
    expect(desktopVersion({ isPackaged: true, version: '0.9.3', appPath: '/does-not-exist' })).toBe('0.9.3');
  });
  it('uses the newest numeric stable release, plain, not the manifest', () => {
    const { git, read } = repo();
    git('tag', 'v0.9.2');
    git('tag', 'v0.9.10');
    git('tag', 'v1.0.0-rc.1');
    git('tag', 'nightly/desktop/v0.9.99');
    git('tag', 'pr-media-99');
    git('commit', '--allow-empty', '-m', 'new code');
    expect(read()).toBe('0.9.10');
  });
  it('expands short release tags to the line release', () => {
    const { git, read } = repo();
    git('tag', 'v0.9');
    expect(read()).toBe('0.9.0');
    git('commit', '--allow-empty', '-m', 'next line');
    git('tag', 'v0.10');
    expect(read()).toBe('0.10.1000');
  });
  it('does not claim a release from an unrelated branch', () => {
    const { git, read } = repo();
    git('tag', 'v0.9.1');
    git('checkout', '-b', 'future');
    git('commit', '--allow-empty', '-m', 'future');
    git('tag', 'v5.0.0');
    git('checkout', 'main');
    expect(read()).toBe('0.9.1');
  });
  it('adds no suffix for local edits', () => {
    const { dir, git, read } = repo();
    writeFileSync(join(dir, 'source'), 'before');
    git('add', 'source');
    git('commit', '-m', 'source');
    git('tag', 'v0.10.1024');
    writeFileSync(join(dir, 'source'), 'after');
    expect(read()).toBe('0.10.1024');
  });
  it('falls back to the manifest version without tags or Git', () => {
    expect(repo().read()).toBe('0.8.2');
    expect(desktopVersion({ isPackaged: false, version: '0.8.2', appPath: '/does-not-exist' })).toBe('0.8.2');
  });
});
