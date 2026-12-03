// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectIconPublishRequest } from '@nekko-agent/shared';
import { ProjectIconPublish } from './ProjectIconPublish.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const request: ProjectIconPublishRequest = { accountId: 'u1', projectKey: 'repo:github:owner/project', target: { kind: 'chat', id: 'chat-id' } };
const result = { checkoutPath: '/code/nested/project', file: 'icon.png' as const };
const preview = { ...result, pngDataUrl: 'data:image/png;base64,aaaa', confirmation: 'preview-token' };

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
const inspect = vi.fn();
const publish = vi.fn();
const published = vi.fn();
const copy = vi.fn();
const button = (text: string) => Array.from(host.querySelectorAll('button')).find((el) => el.textContent === text);
const click = async (text: string) => { await act(async () => button(text)!.click()); };
const render = (value: ProjectIconPublishRequest | null) => act(() => root.render(<ProjectIconPublish request={value} onPublished={published} />));

beforeEach(() => {
  inspect.mockReset().mockResolvedValue(preview);
  publish.mockReset().mockResolvedValue(result);
  published.mockReset();
  copy.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText: copy } });
  vi.stubGlobal('nekko', { previewProjectIconPublish: inspect, publishProjectIcon: publish });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('ProjectIconPublish', () => {
  it('requires a preview and a separate confirmation, and cancel never publishes', async () => {
    render(null);
    expect(host.textContent).toBe('');
    render(request);
    expect(button('Add icon.png')).toBeUndefined();
    await click('Publish to repository…');
    expect(inspect).toHaveBeenCalledWith(request);
    expect(host.textContent).toContain('/code/nested/project/icon.png');
    expect(host.querySelector('img')?.getAttribute('src')).toBe(preview.pngDataUrl);
    expect(document.activeElement).toBe(button('Cancel'));
    await click('Cancel');
    expect(publish).not.toHaveBeenCalled();
    await click('Publish to repository…');
    await click('Add icon.png');
    expect(publish).toHaveBeenCalledExactlyOnceWith(request, preview.confirmation);
    expect(published).toHaveBeenCalledExactlyOnceWith(result);
    expect(host.querySelector('[role=status]')?.textContent).toContain('Added icon.png locally');
    expect(copy).not.toHaveBeenCalled();
    await click('Copy unsent PR draft');
    const text = copy.mock.calls[0][0];
    expect(text).toContain('exact checkout at "/code/nested/project"');
    expect(text).toContain('never fall back to its parent');
    expect(text).toContain('locally added root icon.png');
    expect(text).toContain('no unrelated files, staged edits or commits');
    expect(text).toContain('until I separately approve');
    expect(host.textContent).toContain('Unsent draft copied');
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('offers the chosen PNG and a review-only draft when a root icon prevents a local write', async () => {
    inspect.mockResolvedValueOnce({ ...preview, confirmation: '', localWriteBlockedReason: 'A root icon already exists.' });
    render(request);
    await click('Publish to repository…');
    expect(host.textContent).toContain('A root icon already exists.');
    expect(button('Add icon.png')).toBeUndefined();
    expect(host.querySelector('a[download="project-icon.png"]')?.getAttribute('href')).toBe(preview.pngDataUrl);
    await click('Copy unsent PR draft');
    const text = copy.mock.calls[0][0];
    expect(text).toContain('exact checkout at "/code/nested/project"');
    expect(text).toContain('if icon.svg takes precedence');
    expect(text).toContain('without silently removing it');
    expect(publish).not.toHaveBeenCalled();
    expect(published).not.toHaveBeenCalled();
    await click('Cancel');
    expect(button('Copy unsent PR draft')).toBeUndefined();
  });

  it('requires a new preview after a stale write or account change', async () => {
    render(request);
    await click('Publish to repository…');
    publish.mockRejectedValueOnce(new Error('Preview it again.'));
    await click('Add icon.png');
    expect(host.querySelector('[role=alert]')?.textContent).toBe('Preview it again.');
    expect(button('Add icon.png')).toBeUndefined();
    await click('Publish to repository…');
    render({ ...request, accountId: 'u2' });
    expect(button('Add icon.png')).toBeUndefined();
    expect(publish).toHaveBeenCalledTimes(1);
  });
});
