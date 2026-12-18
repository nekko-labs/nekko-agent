// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CloudStatus } from '@nekko-agent/shared';
import { CloudSignIn } from './CloudSignIn.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let el: HTMLDivElement;
const waitlistJoin = vi.fn();
const fetchSpy = vi.fn();

const signedOut = { signedIn: false, oauthPending: false, sync: { phase: 'signed-out' } } as unknown as CloudStatus;

beforeEach(() => {
  localStorage.clear();
  waitlistJoin.mockReset();
  fetchSpy.mockReset();
  vi.stubGlobal('fetch', fetchSpy);
  (window as unknown as { nekko: object }).nekko = {
    cloudAvailability: async () => ({ signups: 'waitlist' }),
    cloudProviders: async () => [],
    waitlistJoin,
  };
});
afterEach(() => { act(() => root?.unmount()); root = undefined; el?.remove(); vi.unstubAllGlobals(); });

const $ = (id: string) => el.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

/** Opens Create an account as Settings → Account does, waits for the waitlist mode, and fills the form. */
async function openWaitlist(email: string) {
  el = document.body.appendChild(document.createElement('div'));
  root = createRoot(el);
  await act(async () => root!.render(<CloudSignIn status={signedOut} start="welcome" pending={null} onPending={() => {}} onClose={() => {}} />));
  act(() => $('cw-create')!.click());
  const input = $('waitlist-email') as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, email);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('joins the waitlist through the engine, never a fetch from the window (#4985)', async () => {
  waitlistJoin.mockResolvedValue({ ok: true });
  await openWaitlist(' sam@example.com ');
  act(() => $('waitlist-marketing')!.click());
  await act(async () => $('waitlist-join')!.click());

  expect(waitlistJoin).toHaveBeenCalledWith('sam@example.com', true);
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(el.textContent).toContain("You're on the list");
});

it('shows the engine’s message when joining fails', async () => {
  waitlistJoin.mockRejectedValue(new Error("Couldn't reach Nekko Cloud. Check your connection and try again."));
  await openWaitlist('sam@example.com');
  await act(async () => $('waitlist-join')!.click());

  expect(el.querySelector('[role="alert"]')?.textContent).toBe("Couldn't reach Nekko Cloud. Check your connection and try again.");
  expect(el.textContent).not.toContain("You're on the list");
});
