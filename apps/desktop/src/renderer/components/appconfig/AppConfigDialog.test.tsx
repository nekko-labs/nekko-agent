import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DiffView, fileName } from './AppConfigDialog.js';

vi.mock('../../store.js', () => ({ useStore: () => undefined }));

describe('config change dialog', () => {
  it('shows added and removed lines with their signs, and the lines around them quietly', () => {
    const html = renderToStaticMarkup(
      <DiffView hunks={[{ oldStart: 3, newStart: 3, lines: [{ t: 'ctx', s: '  a: 1,' }, { t: 'del', s: '  b: 2,' }, { t: 'add', s: '  "b": 3,' }] }]} />,
    );
    expect(html).toContain('data-diff-line="add"');
    expect(html).toContain('data-diff-line="del"');
    expect(html).toContain('text-success-text');
    expect(html).toContain('text-danger-text');
    expect(html).toContain('&quot;b&quot;: 3,');
    expect(html).toContain('>+<');
    expect(html).toContain('>-<');
  });

  it('names a backup by its file name on either platform', () => {
    expect(fileName(String.raw`C:\Users\a\.openclaw\openclaw.json.nekko-backup-20261201-101500`)).toBe('openclaw.json.nekko-backup-20261201-101500');
    expect(fileName('/home/a/.openclaw/openclaw.json.nekko-backup-20261201-101500')).toBe('openclaw.json.nekko-backup-20261201-101500');
  });
});
