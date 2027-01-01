// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DownloadJob } from '@nekko-agent/shared';
import { VisionFile, resetVisionAnswers } from './VisionFile.js';
import { useStore } from '../store.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MODEL = 'acme/Qwen3.8-27B';
let root: Root | undefined;
let offer: { bytes: number; held: boolean } | null;
let push: (jobs: DownloadJob[]) => void;
let nekko: Record<string, ReturnType<typeof vi.fn>>;

const job = (state: DownloadJob['state'], extra: Partial<DownloadJob> = {}): DownloadJob => ({
  id: `companions:${MODEL}:mmproj-BF16.gguf`, kind: 'model', label: 'x', target: MODEL, state, receivedBytes: 40, totalBytes: 100, startedAt: 1, ...extra,
});

beforeEach(() => {
  offer = { bytes: 931_145_888, held: false };
  nekko = {
    onDownloadsUpdated: vi.fn((cb: typeof push) => { push = cb; return () => {}; }),
    engineDownloads: vi.fn(async () => []),
    engineVisionFile: vi.fn(async () => offer),
    engineDownloadCompanions: vi.fn(async () => ({ ok: true, message: '' })),
    engineCancelDownload: vi.fn(async () => { offer = { ...offer!, held: true }; }),
    updateSettings: vi.fn(async (patch: object) => ({ ...patch })),
  };
  (window as unknown as { nekko: unknown }).nekko = nekko;
  useStore.setState({ settings: {} as never });
  resetVisionAnswers();
});
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = ''; });

const settle = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
async function show(photo = true) {
  root ??= createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root!.render(<VisionFile modelId={MODEL} name="Qwen3.8 27B" photo={photo} />); });
  await settle();
}
const update = async (jobs: DownloadJob[]) => { await act(async () => { push(jobs); }); await settle(); };
const dialog = () => document.querySelector<HTMLElement>('[data-install-for-file]');
const line = () => document.querySelector<HTMLElement>('[data-vision-file]');
async function press(name: string) {
  await act(async () => { [...document.querySelectorAll('button')].find((b) => b.textContent === name)!.click(); });
  await settle();
}

describe('a photo for a model that lacks the file it sees with', () => {
  it('asks with the size, downloads once, and keeps the progress after the photo is sent', async () => {
    await show();
    expect(dialog()!.textContent).toContain('Download what Qwen3.8 27B needs to see photos?');
    expect(dialog()!.textContent).toContain('931 MB download');
    expect(nekko.engineDownloadCompanions).not.toHaveBeenCalled();
    await press('Download');
    expect(nekko.engineDownloadCompanions.mock.calls).toEqual([[MODEL]]);
    await update([job('downloading')]);
    expect(dialog()).toBeNull();
    await show(false);
    expect(line()!.textContent).toContain('40%');
    await update([job('done')]);
    expect(line()).toBeNull();
  });

  it('asks nothing without a photo, and for another model\'s download shows nothing', async () => {
    await show(false);
    await update([job('downloading', { id: 'companions:other:mmproj-F16.gguf', target: 'other' })]);
    expect(dialog()).toBeNull();
    expect(line()).toBeNull();
    expect(nekko.engineVisionFile).not.toHaveBeenCalled();
  });

  it('Not now leaves an offer on a line', async () => {
    await show();
    await press('Not now');
    expect(dialog()).toBeNull();
    expect(nekko.engineDownloadCompanions).not.toHaveBeenCalled();
    expect(line()!.textContent).toContain('needs one more file to see photos');
    await press('Download');
    expect(nekko.engineDownloadCompanions).toHaveBeenCalledOnce();
  });

  it('Always install saves the choice and downloads', async () => {
    await show();
    await press('Always install');
    expect(nekko.updateSettings).toHaveBeenCalledExactlyOnceWith({ installForFiles: true });
    expect(nekko.engineDownloadCompanions).toHaveBeenCalledOnce();
  });

  it('downloads without asking once that is chosen, and a cancel stops that', async () => {
    useStore.setState({ settings: { installForFiles: true } as never });
    await show();
    expect(dialog()).toBeNull();
    expect(nekko.engineDownloadCompanions).toHaveBeenCalledOnce();
    await update([job('downloading')]);
    await press('Cancel');
    expect(nekko.engineCancelDownload).toHaveBeenCalledWith(job('queued').id);
    await update([job('cancelled')]);
    expect(nekko.engineDownloadCompanions).toHaveBeenCalledOnce();
    expect(line()!.textContent).toContain('needs one more file');
  });

  it('says why a download failed and tries again', async () => {
    await show();
    await press('Download');
    await update([job('failed', { message: 'The disk is full.' })]);
    expect(line()!.textContent).toContain('The disk is full.');
    await press('Try again');
    expect(nekko.engineDownloadCompanions).toHaveBeenCalledTimes(2);
  });

  it('says to pick another model when there is no file to fetch', async () => {
    offer = null;
    await show();
    expect(dialog()).toBeNull();
    expect(line()!.textContent).toContain('Pick a model that can.');
  });
});
