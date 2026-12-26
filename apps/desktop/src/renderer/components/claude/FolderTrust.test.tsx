import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FolderTrustView, inside } from './FolderTrust.js';

const waiting = [{ folder: '/work/app', files: ['/work/app/.claude/settings.json', '/work/.mcp.json'] }];
const view = (over: Partial<Parameters<typeof FolderTrustView>[0]> = {}) => renderToStaticMarkup(
  <FolderTrustView waiting={waiting} open={false} busy={false} done={false} onOpen={() => {}} onTrust={() => {}} {...over} />);

describe('trusting a folder’s Claude Code settings from the chat', () => {
  it('offers a review first, never trust without showing the files', () => {
    const closed = view();
    expect(closed).toContain('data-folder-trust-review');
    expect(closed).not.toContain('data-folder-trust-accept');
    const open = view({ open: true });
    expect(open).toContain('/work/app');
    expect(open).toContain('>.claude/settings.json<');
    expect(open).toContain('>/work/.mcp.json<');
    expect(open).toContain('data-folder-trust-accept');
  });
  it('says when it applies, and goes away once nothing waits', () => {
    expect(view({ waiting: [], done: true })).toContain('next message');
    expect(view({ waiting: [] })).toBe('');
  });
  it('shortens only a file inside the folder', () => {
    expect(inside('/work/app', '/work/app/.mcp.json')).toBe('.mcp.json');
    expect(inside('/work/app', '/work/app2/.mcp.json')).toBe('/work/app2/.mcp.json');
    expect(inside('C:\\work', 'C:\\work\\.mcp.json')).toBe('.mcp.json');
  });
});
