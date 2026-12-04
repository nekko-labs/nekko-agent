// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CloudStatus } from '@nekko-agent/shared';
import { CloudSignIn } from './CloudSignIn.js';
import { TEST_PAY_MS } from './CloudWelcomePlan.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => { act(() => root?.unmount()); root = undefined; vi.useRealTimers(); });

const freeAccount = {
  signedIn: true,
  oauthPending: false,
  account: { email: 'sam@example.com', plan: 'free', canSync: false, features: { billing: false } },
  sync: { phase: 'signed-out' },
} as unknown as CloudStatus;

it('never says a Free account is on Pro after the test checkout (#4034)', () => {
  vi.useFakeTimers();
  (window as unknown as { nekko: object }).nekko = { cloudReferralAttribute: async () => {} };
  const el = document.createElement('div');
  root = createRoot(el);
  act(() => root!.render(<CloudSignIn status={freeAccount} pending={null} onPending={() => {}} onClose={() => {}} />));

  const click = (id: string) => act(() => { (el.querySelector(`[data-testid="${id}"]`) as HTMLElement).click(); });
  click('cw-continue');
  click('cw-plan-continue');
  click('cw-pay');
  act(() => { vi.advanceTimersByTime(TEST_PAY_MS); });

  const paid = el.querySelector('[data-testid="cw-checkout"]')!;
  expect(paid.getAttribute('data-state')).toBe('paid');
  expect(paid.textContent).toContain('Test checkout done');
  expect(paid.textContent).toContain('Your plan is still Free.');
  expect(paid.textContent).not.toMatch(/on Pro/);

  click('cw-paid-continue');
  const rows = [...el.querySelectorAll('[data-testid="cw-done"] li')];
  const account = rows[0]!;
  expect(account.textContent).toContain('Free plan');
  expect(account.textContent).toContain('the Pro checkout was a test');
  expect(account.textContent).not.toContain('Nekko Cloud Pro');
  expect(account.className).toBe('is-waiting');
});
