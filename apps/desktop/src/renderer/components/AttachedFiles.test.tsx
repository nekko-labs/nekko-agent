// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { OcrStatus } from '@nekko-agent/shared';
import { AttachedFiles, resetInstallAnswers } from './AttachedFiles.js';
import { useStore } from '../store.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SCAN = 'C:/files/receipt-scan.pdf';
const PHOTO = 'C:/files/photo.jpg';
let root: Root | undefined;
let status: OcrStatus;
let nekko: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  status = { installed: false, installing: false, progress: 0, bytes: 1_016_830_848 };
  nekko = {
    inspectAttachment: vi.fn(async (path: string) => (path === SCAN ? { state: 'scan', pages: 1 } : { state: 'text', pages: 2 })),
    ocrStatus: vi.fn(async () => ({ ...status })),
    ocrInstall: vi.fn(async () => { status = { ...status, installing: true, held: undefined }; return { ...status }; }),
    ocrCancelInstall: vi.fn(async () => { status = { ...status, installing: false, held: true }; }),
    updateSettings: vi.fn(async (patch: object) => ({ ...patch })),
  };
  (window as unknown as { nekko: unknown }).nekko = nekko;
  useStore.setState({ settings: {} as never });
  resetInstallAnswers();
});
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = ''; });

const settle = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
async function show(props: Partial<React.ComponentProps<typeof AttachedFiles>> = {}) {
  if (!root) root = createRoot(document.body.appendChild(document.createElement('div')));
  const paths = props.paths ?? [SCAN];
  await act(async () => { root!.render(<AttachedFiles paths={paths} added={paths} support={{ image: 'no', video: 'no' }} opensFiles={false} notes={{}} onRemove={() => {}} {...props} />); });
  await settle();
}
const dialog = () => document.querySelector<HTMLElement>('[data-install-for-file]');
const line = () => document.querySelector<HTMLElement>('[data-ocr-offer]');
async function press(name: string, within: ParentNode = document) {
  const button = [...within.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name);
  await act(async () => { button!.click(); });
  await settle();
}

describe('a file that needs a model', () => {
  it('asks before anything is installed, and Install installs it once', async () => {
    await show();
    expect(dialog()!.textContent).toContain('receipt-scan.pdf');
    expect(dialog()!.textContent).toContain('1 GB download');
    expect(nekko.ocrInstall).not.toHaveBeenCalled();
    await press('Install', dialog()!);
    expect(dialog()).toBeNull();
    expect(nekko.ocrInstall.mock.calls).toEqual([[]]);
    expect(nekko.updateSettings).not.toHaveBeenCalled();
    expect(line()!.textContent).toContain('Downloading… 0%');
  });

  it('Always install saves the choice, installs, and does not ask for a later file', async () => {
    await show();
    await press('Always install', dialog()!);
    expect(nekko.updateSettings).toHaveBeenCalledExactlyOnceWith({ installForFiles: true });
    // Asked for by name, so it also installs after an earlier cancel; the daemon starts one download however often it is asked.
    expect(nekko.ocrInstall.mock.lastCall).toEqual([]);
    expect(line()!.textContent).toContain('Downloading');
    status = { ...status, installing: false };
    act(() => root!.unmount()); root = undefined;
    await show({ paths: [PHOTO] });
    expect(dialog()).toBeNull();
    expect(nekko.ocrInstall).toHaveBeenLastCalledWith({ auto: true });
  });

  it('a choice that cannot be saved installs nothing', async () => {
    nekko.updateSettings.mockRejectedValue(new Error('disk full'));
    await show();
    await press('Always install', dialog()!);
    expect(dialog()).not.toBeNull();
    expect(nekko.ocrInstall).not.toHaveBeenCalled();
  });

  it('Not now stops asking and leaves the line under the files', async () => {
    await show();
    await press('Not now', dialog()!);
    expect(dialog()).toBeNull();
    await show({ paths: [SCAN, PHOTO] });
    expect(dialog()).toBeNull();
    expect(line()!.textContent).toContain('Install');
    expect(nekko.ocrInstall).not.toHaveBeenCalled();
  });

  it('does not install again by itself after a cancel, and asks for the next file', async () => {
    useStore.setState({ settings: { installForFiles: true } as never });
    await show();
    expect(nekko.ocrInstall.mock.calls).toEqual([[{ auto: true }]]);
    await press('Cancel');
    expect(nekko.ocrInstall).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
    await show({ paths: [SCAN, PHOTO] });
    expect(dialog()!.textContent).toContain('photo.jpg');
    expect(nekko.ocrInstall).toHaveBeenCalledTimes(1);
  });

  it('a failed automatic install says so and waits to be told', async () => {
    useStore.setState({ settings: { installForFiles: true } as never });
    nekko.ocrInstall.mockImplementation(async () => { status = { ...status, error: 'Download failed (503).' }; return { ...status }; });
    await show();
    expect(line()!.textContent).toContain('Download failed (503).');
    expect(line()!.textContent).toContain('Try again');
    expect(nekko.ocrInstall).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });

  it('does not ask about files that were already in the chat', async () => {
    await show({ added: [] });
    expect(dialog()).toBeNull();
    expect(line()).not.toBeNull();
  });

  it('asks nothing for a PDF with text, a photo the model can see, or Claude Code', async () => {
    await show({ paths: ['C:/files/quote.pdf'] });
    expect(dialog()).toBeNull();
    await show({ paths: [PHOTO], support: { image: 'yes', video: 'no' } });
    expect(dialog()).toBeNull();
    await show({ paths: [SCAN, PHOTO], opensFiles: true });
    expect(dialog()).toBeNull();
    expect(nekko.ocrInstall).not.toHaveBeenCalled();
  });
});
