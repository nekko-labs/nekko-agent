import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DownloadJob } from '@nekko-agent/shared';
import { groupDownloads, type DownloadGroup } from './downloadGroups.js';
import { ModelDownloadButton } from './ModelDownloadButton.js';

// The shared download feed, stubbed per test; effects never run in static markup.
const state = vi.hoisted(() => ({ active: false, group: undefined as DownloadGroup | undefined }));
vi.mock('./useDownloadAction.js', () => ({
  useDownloadAction: () => ({ active: state.active, group: state.group, runtimeJobs: [], run: async () => null }),
}));

const job = (extra: Partial<DownloadJob> = {}): DownloadJob => ({ id: 'model:org/repo:Q4', kind: 'model', label: 'Q4', target: 'org/repo', state: 'downloading', startedAt: 1, receivedBytes: 0, ...extra });
const render = (compact: boolean) => renderToStaticMarkup(<ModelDownloadButton modelId="org/repo" quant="Q4" onResult={() => {}} variant="quiet" compact={compact} />);

describe('model download button', () => {
  it('compact shows only a spinner with the status while downloading', () => {
    state.active = true;
    state.group = groupDownloads([job({ receivedBytes: 5, totalBytes: 100 })])[0];
    const html = render(true);
    expect(html).toContain('role="status"');
    expect(html).toContain('title="Downloading… 5%"');
    expect(html).toContain('aria-label="Downloading… 5%"');
    expect(html).toContain('update-spinner');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('progressbar');
  });
  it('compact omits the percent until sizes are known', () => {
    state.active = true;
    state.group = groupDownloads([job()])[0];
    expect(render(true)).toContain('aria-label="Downloading…"');
  });
  it('full keeps the button and progress while downloading', () => {
    state.active = true;
    state.group = groupDownloads([job({ receivedBytes: 5, totalBytes: 100 })])[0];
    const html = render(false);
    expect(html).toContain('<button');
    expect(html).toContain('progressbar');
    expect(html).not.toContain('update-spinner');
  });
  it('compact is the normal button when idle', () => {
    state.active = false;
    state.group = undefined;
    const html = render(true);
    expect(html).toContain('<button');
    expect(html).toContain('Download');
    expect(html).not.toContain('update-spinner');
  });
  it('full shows Cancel beside Downloading… once a job is active', () => {
    state.active = true;
    state.group = groupDownloads([job({ receivedBytes: 5, totalBytes: 100 })])[0];
    const html = render(false);
    expect(html).toContain('aria-label="Cancel download"');
    expect(html).toContain('title="Cancel and delete the downloaded files"');
    expect(html).not.toMatch(/aria-label="Cancel download"[^>]*disabled/);
  });
  it('Cancel waits for a job to exist (the preparing phase)', () => {
    state.active = true;
    state.group = undefined;
    expect(render(false)).toMatch(/<button[^>]*aria-label="Cancel download"[^>]*disabled/);
  });
  it('compact and idle have no Cancel', () => {
    state.active = true;
    state.group = groupDownloads([job()])[0];
    expect(render(true)).not.toContain('Cancel download');
    state.active = false;
    state.group = undefined;
    expect(render(false)).not.toContain('Cancel download');
  });
});
