// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const toast = vi.hoisted(() => vi.fn());
vi.mock('../store.js', () => ({ useStore: { getState: () => ({ pushToast: toast }) } }));
vi.mock('../gentleface-icons.js', async (orig) => ({ ...(await orig<object>()), GfGlobeIcon: () => null }));
vi.mock('../icons.js', () => ({ CopyIcon: () => null, LockIcon: () => null, UserIcon: () => null }));
import { SharePanel } from './ArtifactLinkMenu.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const person = (email: string) => ({ email, name: null, role: 'viewer', openedAt: null });
let root: Root;
let host: HTMLElement;
let puts: Array<{ people: string[]; notify: boolean }>;
let server: string[];
let deletedAt: string | null;
const listed = () => [...host.querySelectorAll('[data-share-person]')].map((e) => e.getAttribute('data-share-person'));
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const set = (el: Element, value: string) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
};
const add = async (email: string) => {
  const field = host.querySelector('input')!;
  await act(async () => set(field, email));
  await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
};

beforeEach(async () => {
  puts = []; server = ['ana@acme.co', 'bo@acme.co']; deletedAt = null;
  localStorage.setItem('nekko.shares.v1', JSON.stringify({ '/w/a.html': { id: 'AAAAAAAAAAAAAAAAAAAAAA', key: 'AAAA', revision: 1, digest: 'd', updatedAt: new Date().toISOString() } }));
  (window as unknown as { nekko: unknown }).nekko = {
    cloudStatus: async () => ({ signedIn: true, account: { email: 'me@acme.co', plan: 'pro', features: { libraryCloud: true } } }),
    readFile: async () => { throw new Error('not read in this test'); },
    cloudApi: async (method: string, path: string, body?: { people: Array<{ email: string }>; notify?: unknown }) => {
      if (path.includes('/suggest')) return { people: [], orgs: [] };
      let emailed = 0;
      if (method === 'PUT' && body) {
        const next = body.people.map((p) => p.email);
        puts.push({ people: next, notify: !!body.notify });
        if (body.notify) emailed = next.filter((e) => !server.includes(e)).length;
        server = next;
      }
      return { id: 'AAAAAAAAAAAAAAAAAAAAAA', revision: 1, deletedAt, access: 'people', linkRole: 'viewer', org: null, people: server.map(person), emailed };
    },
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); localStorage.clear(); vi.clearAllMocks(); });
const open = async () => { act(() => root.render(<SharePanel path="/w/a.html" onClose={() => {}} />)); await settle(); };

it.each(['pro', 'free'])('refreshes a stale %s restriction before offering plans or uploading', async (plan) => {
  localStorage.clear();
  const readFile = vi.fn();
  const cloudRefresh = vi.fn(window.nekko.cloudStatus);
  Object.assign(window.nekko, {
    cloudStatus: async () => ({ signedIn: true, account: { plan, features: { libraryCloud: false } } }),
    cloudRefresh, readFile,
  });
  await open();
  expect(cloudRefresh).toHaveBeenCalledOnce();
  expect(host.textContent).not.toContain('See plans');
  expect(host.querySelector('input[role="combobox"]')).not.toBeNull();
  expect(host.querySelector('select')?.value).toBe('people');
  expect(readFile).not.toHaveBeenCalled();
});

it('keeps a paid account private without an upsell when refresh fails', async () => {
  Object.assign(window.nekko, {
    cloudStatus: async () => ({ signedIn: true, account: { plan: 'pro', features: { libraryCloud: false } } }),
    cloudRefresh: async () => { throw new Error('offline'); },
  });
  await open();
  expect(host.textContent).toContain('Only you');
  expect(host.textContent).toContain('Your own server');
  expect(host.textContent).not.toContain('See plans');
  expect(host.textContent).not.toContain('Sign in');
  // A previous share for this path must not substitute its key for an Only you link.
  const writeText = vi.fn();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  try {
    await act(async () => host.querySelector<HTMLButtonElement>('[data-share-copy]')!.click());
    expect(writeText).toHaveBeenCalledWith('https://app.nekkoagent.com/open#path=%2Fw%2Fa.html');
  } finally { vi.unstubAllGlobals(); }
});

it('removing someone never adds the people still waiting for Send, and Send still emails them', async () => {
  await open();
  await add('new@acme.co');
  await act(async () => set(host.querySelector('[data-share-person="ana@acme.co"] select')!, 'remove'));
  await settle();
  expect(puts).toEqual([{ people: ['bo@acme.co'], notify: false }]);
  expect(listed()).toEqual(['bo@acme.co', 'new@acme.co']);
  await act(async () => toast.mock.calls.at(-1)![2].action.run());
  await settle();
  expect(puts[1]).toEqual({ people: ['bo@acme.co', 'ana@acme.co'], notify: false });
  expect(listed()).toEqual(['bo@acme.co', 'ana@acme.co', 'new@acme.co']);
  await act(async () => host.querySelector<HTMLButtonElement>('[data-share-send]')!.click());
  await settle();
  expect(puts[2]).toEqual({ people: ['bo@acme.co', 'ana@acme.co', 'new@acme.co'], notify: true });
  expect(toast).toHaveBeenLastCalledWith('success', expect.stringContaining('new@acme.co'));
});

it('a share that was stopped elsewhere opens as a file not shared yet', async () => {
  deletedAt = '2026-12-10T00:00:00Z';
  await open();
  expect(host.querySelector('[data-share-stop]')).toBeNull();
  expect(localStorage.getItem('nekko.shares.v1')).toBe('{}');
});
