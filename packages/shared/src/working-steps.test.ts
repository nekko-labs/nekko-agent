import { describe, expect, it } from 'vitest';
import { isProjectChat, parseWorkingSteps, stepsFolded } from './working-steps.js';

describe('smart working steps', () => {
  it('treats a repository, changed files, a PR, sandbox repos or a folder in steady use as a project', () => {
    expect(isProjectChat({})).toBe(false);
    expect(isProjectChat({ folderChats: 2 })).toBe(false);
    expect(isProjectChat({ folderChats: 3 })).toBe(true);
    expect(isProjectChat({ repo: true })).toBe(true);
    expect(isProjectChat({ changedFiles: 1 })).toBe(true);
    expect(isProjectChat({ prs: 1 })).toBe(true);
    expect(isProjectChat({ sandboxRepos: 1 })).toBe(true);
  });
  it('folds a conversation under Smart, never under Always show, always under Always fold', () => {
    expect(stepsFolded('smart', false)).toBe(true);
    expect(stepsFolded('smart', true)).toBe(false);
    expect(stepsFolded('show', false)).toBe(false);
    expect(stepsFolded('fold', true)).toBe(true);
  });
  it('defaults to Smart for anything unsaved or unknown', () => {
    expect(parseWorkingSteps(null)).toBe('smart');
    expect(parseWorkingSteps('detailed')).toBe('smart');
    expect(parseWorkingSteps('fold')).toBe('fold');
  });
});
