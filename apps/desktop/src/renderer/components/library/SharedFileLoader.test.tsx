import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '../../store.js';
import type { SharedOpening } from '../../sharedLinkOpen.js';
import { openSharedLink, SharedFileCard, SharedFileLoader } from './SharedFileLoader.js';

const vector = JSON.parse(readFileSync(new URL('../../../../../../scripts/fixtures/share-v1-vector.json', import.meta.url), 'utf8'));
const ID = 'AAAAAAAAAAAAAAAAAAAAAA';
const link = { id: ID, key: vector.key as string };
const card = (o: Omit<SharedOpening, 'id' | 'key'>) => renderToStaticMarkup(<SharedFileCard opening={{ ...link, ...o }} />);

function app(cloud: () => Promise<unknown>) {
  const saved: Array<[string, string, Uint8Array]> = [];
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('window', {
    nekko: {
      cloudApi: vi.fn(cloud),
      saveSharedCopy: vi.fn(async (id: string, name: string, bytes: Uint8Array) => { saved.push([id, name, bytes]); return `/data/shared-with-you/${id}/${name}`; }),
    },
    dispatchEvent: () => true,
  });
  return saved;
}

afterEach(() => {
  vi.unstubAllGlobals();
  useStore.setState({ sharedOpening: null, libraryRequest: null });
});

describe('the loader over Library (#4720)', () => {
  it('shows nothing when no link is opening', () => {
    expect(renderToStaticMarkup(<SharedFileLoader />)).toBe('');
  });

  it('names the step it is on, with the earlier ones ticked', () => {
    const out = card({ name: 'checkout-design.html', stage: 'unlock', problem: null });
    expect(out).toContain('Opening “checkout-design.html”');
    expect(out).toContain('Shared with you · from Nekko Cloud');
    expect(out).toMatch(/data-state="done"[^>]*>.*Downloaded/);
    expect(out).toMatch(/data-state="on"[^>]*>.*Unlocking on this computer/);
    expect(out).toContain('aria-valuenow="70"');
  });

  it('your own file skips straight to opening it', () => {
    const out = card({ name: 'a.html', stage: 'open', problem: null, own: true });
    expect(out).toContain('Your file on this computer');
    expect(out).not.toContain('Downloading');
  });

  it('offers browser verification without requiring an account', () => {
    const out = card({ name: null, stage: 'download', problem: 'guest' });
    expect(out).toContain('Continue in browser');
    expect(out).not.toContain('>Sign in<');
  });

  it('sign-in needed offers Sign in and the web, with the link to the same file', () => {
    const out = card({ name: null, stage: 'download', problem: 'sign-in' });
    expect(out).toContain('Sign in to open this file');
    expect(out).toContain('>Sign in<');
    expect(out).toContain(`href="https://app.nekkoagent.com/s/${ID}#k=${vector.key}"`);
  });

  it('a file no longer shared offers only Close', () => {
    const out = card({ name: null, stage: 'download', problem: 'gone' });
    expect(out).toContain('This file is no longer shared');
    expect(out).not.toContain('View on the web');
    expect(out).toContain('>Close<');
  });
});

describe('opening a link in the app', () => {
  it('moves to Library, keeps the unlocked copy, opens it and fades the card', async () => {
    const saved = app(async () => ({ blob: vector.blob }));
    await openSharedLink(link, 0);
    const s = useStore.getState();
    expect(s.view).toBe('artifacts');
    expect(saved[0][0]).toBe(ID);
    expect(new TextDecoder().decode(saved[0][2])).toBe(vector.text);
    expect(s.libraryRequest?.path).toBe(`/data/shared-with-you/${ID}/${vector.name}`);
    expect(s.sharedOpening?.closing).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    expect(useStore.getState().sharedOpening).toBeNull();
  });

  it('leaves the card up, saying why, when Nekko Cloud refuses', async () => {
    app(async () => { throw new Error('no-access'); });
    await openSharedLink(link, 0);
    expect(useStore.getState().sharedOpening?.problem).toBe('denied');
    expect(useStore.getState().libraryRequest).toBeNull();
  });
});
