// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ProviderConfig } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { ModelsView } from './ModelsView.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lmstudio = { id: 'lmstudio-1234', kind: 'lmstudio', label: 'LM Studio', baseUrl: 'http://localhost:1234/v1', enabled: true } as ProviderConfig;

describe('adding a local server', () => {
  let root: Root | undefined;
  let host: HTMLDivElement;
  const discoverProviders = vi.fn<() => Promise<ProviderConfig[]>>();
  const pushToast = vi.fn();
  beforeEach(() => {
    discoverProviders.mockReset(); pushToast.mockReset();
    (window as unknown as { nekko: unknown }).nekko = { discoverProviders };
    useStore.setState({ providers: [], refreshProviders: async () => {}, pushToast, addProviderKind: null } as never);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<ModelsView localOnly />));
  });
  afterEach(() => { act(() => root?.unmount()); host.remove(); root = undefined; });
  const click = async (label: string) => {
    await act(async () => { host.querySelector<HTMLButtonElement>(`[aria-label="Add ${label}"]`)!.click(); });
  };

  it('looks for nothing until Add is clicked', () => {
    expect(discoverProviders).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain('Discover local servers');
  });
  it('connects a running server of that kind instead of opening the form', async () => {
    discoverProviders.mockResolvedValue([lmstudio]);
    await click('LM Studio');
    expect(discoverProviders).toHaveBeenCalledOnce();
    expect(pushToast).toHaveBeenCalledWith('success', expect.stringContaining('Found LM Studio running'));
    expect(host.querySelector('[data-provider-setup]')).toBeNull();
  });
  it('opens the form when none is running', async () => {
    discoverProviders.mockResolvedValue([]);
    await click('Ollama');
    expect(discoverProviders).toHaveBeenCalledOnce();
    expect(host.querySelector('[data-provider-setup="ollama"]')).not.toBeNull();
    expect(pushToast).not.toHaveBeenCalled();
  });
  it('says what else it found running while looking', async () => {
    discoverProviders.mockResolvedValue([lmstudio]);
    await click('Ollama');
    expect(pushToast).toHaveBeenCalledWith('success', expect.stringContaining('Also found LM Studio'));
    expect(host.querySelector('[data-provider-setup="ollama"]')).not.toBeNull();
  });
});
