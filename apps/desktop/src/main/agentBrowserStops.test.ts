import { describe, expect, it, vi } from 'vitest';
import { classifyStop, findStop, hostInSites, navigationStop, refsFromSnapshot, type PageFacts, type TargetFacts } from './agentBrowserStops.js';

const plain: PageFacts = { paymentFields: false, checkoutPath: false };
const paying: PageFacts = { paymentFields: true, checkoutPath: false };
const checkout: PageFacts = { paymentFields: false, checkoutPath: true };
const button = (label: string, more: Partial<TargetFacts> = {}): TargetFacts => ({ tag: 'button', label, ...more });
const field = (more: Partial<TargetFacts> = {}): TargetFacts => ({ tag: 'input', type: 'text', label: '', ...more });

describe('what counts as a stop', () => {
  it('stops before a button that spends money, in English and Japanese', () => {
    for (const label of ['Pay now', 'Pay $11.40 now', 'Buy', 'Buy now', 'Purchase', 'Place your order', 'Place order', 'Complete purchase', 'Confirm and pay', 'Confirm payment', 'Donate', 'Add funds', 'Send money', 'Order now', '購入する', 'お支払いへ', '注文を確定する', '決済']) {
      expect(classifyStop({ action: 'click' }, button(label), plain), label).toBe('pay');
    }
  });

  it('does not stop for words that only look like paying', () => {
    for (const label of ['Payments', 'Billing', 'Invoices', 'Download PDF', 'Paypal settings', 'Buyer guide', 'View order', 'Order history', 'Repay schedule', 'Next', 'Continue', 'Sign in', 'Search']) {
      expect(classifyStop({ action: 'click' }, button(label), plain), label).toBeUndefined();
    }
  });

  it('treats an ordinary button as paying when its form takes a card or the address is the checkout', () => {
    for (const label of ['Continue', 'Confirm', 'Submit', 'Subscribe', 'Upgrade', 'Start trial', '確定', '次へ']) {
      expect(classifyStop({ action: 'click' }, button(label, { paymentForm: true }), paying), label).toBe('pay');
      expect(classifyStop({ action: 'click' }, button(label), checkout), label).toBe('pay');
      expect(classifyStop({ action: 'click' }, button(label), plain), label).toBeUndefined();
    }
    // Something else on a payment page is not the payment.
    expect(classifyStop({ action: 'click' }, button('Back to cart', { paymentForm: true }), paying)).toBeUndefined();
  });

  it('stops before typing a password or a card number, never an ordinary field', () => {
    for (const action of ['fill', 'type']) {
      expect(classifyStop({ action }, field({ type: 'password' }), plain)).toBe('password');
      expect(classifyStop({ action }, field({ autocomplete: 'current-password' }), plain)).toBe('password');
      expect(classifyStop({ action }, field({ name: 'user_password' }), plain)).toBe('password');
      expect(classifyStop({ action }, { role: 'textbox', label: 'Password' }, plain)).toBe('password');
      expect(classifyStop({ action }, { role: 'textbox', label: 'パスワード' }, plain)).toBe('password');
      expect(classifyStop({ action }, field({ autocomplete: 'cc-number' }), paying)).toBe('pay');
      expect(classifyStop({ action }, field({ name: 'cardNumber card-number' }), paying)).toBe('pay');
      expect(classifyStop({ action }, { role: 'textbox', label: 'Security code' }, paying)).toBe('pay');
      expect(classifyStop({ action }, field({ name: 'email', label: 'Email' }), plain)).toBeUndefined();
      expect(classifyStop({ action }, { role: 'textbox', label: 'Search invoices' }, plain)).toBeUndefined();
      // Typing into whatever has focus, with nothing known about it.
      expect(classifyStop({ action }, undefined, plain)).toBeUndefined();
    }
  });

  it('stops before sending and deleting', () => {
    for (const label of ['Send', 'Send message', 'Post', 'Publish', 'Reply', 'Invite', '送信', '投稿する']) expect(classifyStop({ action: 'click' }, button(label), plain), label).toBe('send');
    for (const label of ['Delete', 'Delete app', 'Remove member', 'Cancel subscription', 'Cancel my plan', 'Close account', 'Unsubscribe', 'Revoke token', '削除', '解約する']) expect(classifyStop({ action: 'click' }, button(label), plain), label).toBe('delete');
    for (const label of ['Cancel', 'Close', 'Posts', 'Sender settings']) expect(classifyStop({ action: 'click' }, button(label), plain), label).toBeUndefined();
    // Paying wins when a label says both.
    expect(classifyStop({ action: 'click' }, button('Send money'), plain)).toBe('pay');
  });

  it('treats Enter and Space as pressing the thing, and other keys as nothing', () => {
    expect(classifyStop({ action: 'press', key: 'Enter' }, button('Pay now'), plain)).toBe('pay');
    expect(classifyStop({ action: 'press', key: 'Space' }, button('Delete'), plain)).toBe('delete');
    expect(classifyStop({ action: 'press', key: 'Control+Enter' }, button('Send'), plain)).toBe('send');
    expect(classifyStop({ action: 'press', key: 'Tab' }, button('Pay now'), plain)).toBeUndefined();
    expect(classifyStop({ action: 'press', key: 'ArrowDown' }, undefined, paying)).toBeUndefined();
  });

  it('treats Enter in a field as submitting its form', () => {
    // The field's label is what was typed, never a reason to stop.
    expect(classifyStop({ action: 'press', key: 'Enter' }, field({ label: 'delete me' }), plain)).toBeUndefined();
    expect(classifyStop({ action: 'press', key: 'Enter' }, { role: 'searchbox', label: 'pay' }, plain)).toBeUndefined();
    expect(classifyStop({ action: 'press', key: 'Enter' }, field({ paymentForm: true }), paying)).toBe('pay');
    // Nothing known about the focus, on a page that takes a card.
    expect(classifyStop({ action: 'press', key: 'Enter' }, undefined, paying)).toBe('pay');
    expect(classifyStop({ action: 'press', key: 'Enter' }, undefined, plain)).toBeUndefined();
    // Clicking into a field is only a click.
    expect(classifyStop({ action: 'click' }, field({ paymentForm: true }), paying)).toBeUndefined();
  });

  it('asks about every script, as a payment where money can be spent', () => {
    expect(classifyStop({ action: 'evaluate', expression: 'document.title' }, undefined, plain)).toBe('script');
    expect(classifyStop({ action: 'evaluate', expression: 'document.forms[0].submit()' }, undefined, paying)).toBe('pay');
    expect(classifyStop({ action: 'evaluate', expression: '1' }, undefined, checkout)).toBe('pay');
  });

  it('never stops an action that only reads', () => {
    for (const action of ['navigate', 'inspect', 'snapshot', 'extract', 'scroll', 'wait', 'screenshot', 'tabs', 'logs']) {
      expect(classifyStop({ action }, button('Pay now', { paymentForm: true }), paying), action).toBeUndefined();
    }
  });
});

describe('refs from a snapshot', () => {
  it('remembers what each ref is', () => {
    const refs = refsFromSnapshot('Billing\n- link "Invoices" [ref=e1]\n  - button "Pay $11.40 now" [ref=e2]\n- textbox "Email" [required, ref=e43]\n- button "Say \\"hi\\"" [disabled, ref=e7]\nUse a ref such as @e1');
    expect(Object.fromEntries(refs)).toEqual({
      '@e1': { role: 'link', label: 'Invoices' },
      '@e2': { role: 'button', label: 'Pay $11.40 now' },
      '@e43': { role: 'textbox', label: 'Email' },
      '@e7': { role: 'button', label: 'Say "hi"' },
    });
    expect(refsFromSnapshot('No interactive elements.').size).toBe(0);
  });
});

describe('a task covers its sites', () => {
  it('matches a site and its subdomains only', () => {
    const sites = ['fly.io', 'posthog.com', 'localhost', '127.0.0.1'];
    for (const host of ['fly.io', 'www.fly.io', 'us.posthog.com', 'US.PostHog.com.', 'localhost', '127.0.0.1']) expect(hostInSites(host, sites), host).toBe(true);
    for (const host of ['notfly.io', 'fly.io.evil.com', 'evil.localhost', '9.127.0.0.1', '']) expect(hostInSites(host, sites), host).toBe(false);
  });
});

describe('finding the stop for an action', () => {
  const pageAt = (url: string, probe: unknown) => ({ url: () => url, evaluate: vi.fn(async () => probe) }) as any;
  const none = new Map<string, { role: string; label: string }>();

  it('reads the element a selector names and stops for it', async () => {
    const page = pageAt('https://fly.io/dashboard/billing', { target: { tag: 'button', label: 'Pay $11.40 now', paymentForm: false }, page: plain });
    expect(await findStop(page, { action: 'click', selector: '#pay' }, none)).toEqual({ kind: 'pay', label: 'Pay $11.40 now', host: 'fly.io' });
    expect(page.evaluate).toHaveBeenCalledWith(expect.any(Function), { selector: '#pay', focused: false });
    // Asked and agreed: the same step now runs.
    expect(await findStop(page, { action: 'click', selector: '#pay', confirmed: ['pay'] }, none)).toBeUndefined();
    // Agreeing to something else is not agreeing to this.
    expect(await findStop(page, { action: 'click', selector: '#pay', confirmed: ['send', 'site'] }, none)).toMatchObject({ kind: 'pay' });
  });

  it('goes by the snapshot for a ref, and looks at the focus when there is no selector', async () => {
    const page = pageAt('https://mail.example/compose', { target: null, page: plain });
    const refs = new Map([['@e4', { role: 'button', label: 'Send' }], ['@e5', { role: 'textbox', label: 'Password' }]]);
    expect(await findStop(page, { action: 'click', selector: '@e4' }, refs)).toEqual({ kind: 'send', label: 'Send', host: 'mail.example' });
    expect(page.evaluate).toHaveBeenLastCalledWith(expect.any(Function), { selector: null, focused: false });
    expect(await findStop(page, { action: 'fill', selector: '@e5', value: 'x' }, refs)).toMatchObject({ kind: 'password' });
    await findStop(page, { action: 'type', text: 'hello' }, refs);
    expect(page.evaluate).toHaveBeenLastCalledWith(expect.any(Function), { selector: null, focused: true });
  });

  it('treats an unreadable ref as paying only where money can be spent', async () => {
    expect(await findStop(pageAt('https://shop.example/checkout', { target: null, page: paying }), { action: 'click', selector: '@e99' }, none)).toEqual({ kind: 'pay', label: '', host: 'shop.example' });
    expect(await findStop(pageAt('https://shop.example/', { target: null, page: plain }), { action: 'click', selector: '@e99' }, none)).toBeUndefined();
  });

  it('stops before acting on a site outside the task, then for the step itself', async () => {
    const page = pageAt('https://checkout.stripe.com/c/pay', { target: { tag: 'button', label: 'Pay' }, page: paying });
    const input = { action: 'click', selector: 'button', sites: ['fly.io'] };
    expect(await findStop(page, input, none)).toEqual({ kind: 'site', label: '', host: 'checkout.stripe.com' });
    expect(page.evaluate).not.toHaveBeenCalled();
    expect(await findStop(page, { ...input, confirmed: ['site'] }, none)).toMatchObject({ kind: 'pay' });
    expect(await findStop(page, { ...input, sites: ['fly.io', 'stripe.com'] }, none)).toMatchObject({ kind: 'pay' });
    expect(await findStop(page, { ...input, confirmed: ['site', 'pay'] }, none)).toBeUndefined();
    // Reading another site's page is not acting on it.
    expect(await findStop(page, { action: 'inspect', sites: ['fly.io'] }, none)).toBeUndefined();
  });

  it('still judges a page the probe cannot run in', async () => {
    const broken = { url: () => 'https://a.example/', evaluate: vi.fn(async () => { throw new Error('crashed'); }) } as any;
    expect(await findStop(broken, { action: 'evaluate', expression: '1' }, none)).toMatchObject({ kind: 'script' });
    expect(await findStop(broken, { action: 'click', selector: '#x' }, none)).toBeUndefined();
    // A page that answers with something else entirely is treated the same.
    expect(await findStop(pageAt('https://a.example/', 'Body'), { action: 'click', selector: '#x' }, none)).toBeUndefined();
  });
});

describe('opening an address', () => {
  it('stops for one outside the task, before anything loads', () => {
    const sites = ['fly.io'];
    expect(navigationStop({ action: 'navigate', url: 'https://evil.example/x', sites })).toEqual({ kind: 'site', label: '', host: 'evil.example' });
    expect(navigationStop({ action: 'tab_new', url: 'https://evil.example/', sites })).toMatchObject({ kind: 'site' });
    expect(navigationStop({ action: 'navigate', url: 'https://api.fly.io/', sites })).toBeUndefined();
    expect(navigationStop({ action: 'navigate', url: 'https://evil.example/', sites, confirmed: ['site'] })).toBeUndefined();
    // No task, no boundary; and a tab with no address opens nothing.
    expect(navigationStop({ action: 'navigate', url: 'https://evil.example/' })).toBeUndefined();
    expect(navigationStop({ action: 'tab_new', sites })).toBeUndefined();
    expect(navigationStop({ action: 'click', selector: 'a', sites })).toBeUndefined();
  });
});
