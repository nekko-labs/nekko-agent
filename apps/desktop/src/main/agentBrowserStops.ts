import type { AgentPage as Page } from './agentPage.js';
import { isElementRef } from './agentPage.js';

/**
 * Stops: the steps the in-app browser will not take until the person has
 * been asked (spec/agents/web-tasks.md). The bridge, not the model, looks at
 * what an action is about to touch and answers with a stop instead of
 * acting. The engine asks (paying and passwords in every mode, the rest by
 * the chat's mode) and sends the step again with the stop confirmed.
 *
 * These are heuristics over the page as it is right now: labels, field types
 * and the address. They catch the ordinary cases on ordinary sites. A page
 * that sets out to hide what a button does can defeat them, so the task's
 * list of sites is the outer boundary, not this file.
 */
export type StopKind = 'pay' | 'password' | 'send' | 'delete' | 'script' | 'site';
export interface Stop { kind: StopKind; label: string; host: string; /** A `site` stop for a site the kept browser is signed in to: asked in every mode. */ signedIn?: boolean }

/** Actions that can change something on the page; the rest only read. */
export const GUARDED_ACTIONS = new Set(['click', 'fill', 'type', 'press', 'evaluate']);

/** What the bridge knows about the element an action targets. */
export interface TargetFacts {
  /** Accessible role, when the target is a snapshot ref. */
  role?: string;
  tag?: string;
  type?: string;
  autocomplete?: string;
  /** The field's `name`, `id` and placeholder, for telling what it holds. */
  name?: string;
  /** What the person would read on it: its text, value or accessible name. */
  label?: string;
  /** Its form (or the page, when it has none) has card or payment fields. */
  paymentForm?: boolean;
}
export interface PageFacts {
  /** The page has card fields or a payment provider's frame. */
  paymentFields: boolean;
  /** The address reads like the last step of buying something. */
  checkoutPath: boolean;
}

const PAY = /\b(pay|buy|purchase|donate)\b|\b(place|complete|confirm|submit)\s+(your\s+|the\s+|my\s+)?(order|purchase|payment)\b|\border\s+now\b|\bconfirm\s+and\s+pay\b|\badd\s+funds\b|\btop\s+up\b|\bsend\s+money\b|購入|支払|注文を確定|注文する|決済|課金|送金|振込|振り込/i;
/** Says nothing about money alone, but on a payment form it is the button that spends. */
const GENERIC = /\b(confirm|continue|submit|complete|finish|proceed|agree|subscribe|upgrade|start|next|done|ok)\b|確認|確定|次へ|申し込|登録/i;
const SEND = /\b(send|post|publish|reply|tweet|invite|share)\b|送信|投稿|公開|返信|招待/i;
const DELETE = /\b(delete|remove|destroy|erase|deactivate|unsubscribe|revoke|permanently)\b|\bcancel\s+(my\s+|your\s+|the\s+)?(subscription|plan|account|order|membership)\b|\bclose\s+(my\s+|your\s+)?account\b|削除|解約|退会|取り消|キャンセル/i;
const PASSWORD = /pass(word|code|phrase)|パスワード|暗証/i;
const CARD = /card.?(number|no\b|num)|cardnumber|cc.?(num|number|csc|exp)|\b(cvc|cvv|csc)\b|security.?code|カード番号|セキュリティコード/i;
const TEXT_ENTRY = new Set(['', 'text', 'search', 'email', 'tel', 'url', 'number', 'password']);

const isPasswordField = (t: TargetFacts) => t.type === 'password' || /password/i.test(t.autocomplete ?? '') || PASSWORD.test(t.name ?? '') || ((t.role === 'textbox' || t.tag === 'input') && PASSWORD.test(t.label ?? ''));
const isCardField = (t: TargetFacts) => /^cc-/i.test(t.autocomplete ?? '') || CARD.test(t.name ?? '') || ((t.role === 'textbox' || t.tag === 'input') && CARD.test(t.label ?? ''));
/** A field you type in: Enter there submits its form, and its label is what was typed, not what it does. */
const isTextEntry = (t: TargetFacts) => t.role === 'textbox' || t.role === 'searchbox' || t.role === 'combobox' || t.tag === 'textarea' || t.tag === 'select' || (t.tag === 'input' && TEXT_ENTRY.has((t.type ?? '').toLowerCase()));
const activates = (key: unknown) => typeof key === 'string' && /^(enter|numpadenter|space| )$/i.test(key.split('+').pop() ?? '');

/** The stop an action would hit, from facts alone. Pure, so every rule is tested without a page. */
export function classifyStop(input: Record<string, unknown>, target: TargetFacts | undefined, page: PageFacts): Exclude<StopKind, 'site'> | undefined {
  const action = input.action;
  if (action === 'evaluate') return page.paymentFields || page.checkoutPath ? 'pay' : 'script';
  if (action === 'fill' || action === 'type') {
    if (!target) return undefined;
    if (isPasswordField(target)) return 'password';
    if (isCardField(target)) return 'pay';
    return undefined;
  }
  if (action !== 'click' && !(action === 'press' && activates(input.key))) return undefined;
  const spends = target?.paymentForm || (!target && page.paymentFields);
  // Enter in a field submits the form it is in.
  if (!target || isTextEntry(target)) return action === 'press' && spends ? 'pay' : undefined;
  const label = target.label ?? '';
  if (PAY.test(label)) return 'pay';
  if (GENERIC.test(label) && (spends || page.checkoutPath)) return 'pay';
  if (SEND.test(label)) return 'send';
  if (DELETE.test(label)) return 'delete';
  return undefined;
}

/** A snapshot line: `- button "Pay now" [ref=e12]`. */
const SNAPSHOT_LINE = /^\s*-\s*([A-Za-z]+)\s+"((?:[^"\\]|\\.)*)".*\bref=(e\d+)\b/;

/** What each ref in a snapshot is, so an action on a ref can be judged without the DOM. */
export function refsFromSnapshot(tree: string): Map<string, { role: string; label: string }> {
  const refs = new Map<string, { role: string; label: string }>();
  for (const line of tree.split('\n')) {
    const match = SNAPSHOT_LINE.exec(line);
    if (match) refs.set(`@${match[3]}`, { role: match[1].toLowerCase(), label: match[2].replace(/\\(.)/g, '$1') });
  }
  return refs;
}

interface Probe { target: TargetFacts | null; page: PageFacts }

/**
 * Runs in the page. Self-contained: it is serialized and sent there.
 * `selector` null means the focused element.
 */
function probeInPage(args: { selector: string | null; focused: boolean }): Probe {
  const cardField = 'input[autocomplete^="cc-" i], input[name*="card" i][name*="num" i], input[id*="card" i][id*="num" i], input[name*="cvc" i], input[name*="cvv" i], input[id*="cvc" i], input[id*="cvv" i], input[placeholder*="card number" i], input[aria-label*="card number" i]';
  const payFrame = /(^|\.)(stripe\.com|stripe\.network|paypal\.com|braintreegateway\.com|braintree-api\.com|adyen\.com|checkout\.com|squareup\.com|squarecdn\.com|pay\.google\.com|pay\.jp|komoju\.com)$/i;
  const hasPayment = (root: ParentNode): boolean => {
    if (root.querySelector(cardField)) return true;
    for (const frame of Array.from(root.querySelectorAll('iframe[src]'))) {
      try { if (payFrame.test(new URL((frame as HTMLIFrameElement).src, location.href).hostname)) return true; } catch { /* not an address */ }
    }
    return false;
  };
  const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const page: PageFacts = {
    paymentFields: hasPayment(document),
    checkoutPath: /\/(checkout|payment|payments\/new|pay|purchase|order\/(confirm|review)|cart\/confirm|billing\/pay)(\/|$|\?)/i.test(location.pathname),
  };
  let el: Element | null = null;
  try { el = args.selector ? document.querySelector(args.selector) : args.focused ? document.activeElement : null; } catch { el = null; }
  if (!el || el === document.body || el === document.documentElement) return { target: null, page };
  // A click on an icon or a span inside a button is a click on the button.
  const control = el.closest('button, a[href], input, select, textarea, [role="button"], [role="link"], [role="menuitem"]') ?? el;
  const input = control as HTMLInputElement;
  const labelled = control.getAttribute('aria-labelledby')?.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
  const forLabel = control.id ? document.querySelector(`label[for="${CSS.escape(control.id)}"]`)?.textContent : undefined;
  const tag = control.tagName.toLowerCase();
  const typed = tag === 'input' && !['submit', 'button', 'reset', 'image'].includes((input.type || '').toLowerCase());
  const label = clean(control.getAttribute('aria-label')) || clean(labelled) || clean(forLabel) || clean(control.closest('label')?.textContent)
    || (typed ? clean(input.placeholder) : clean((control as HTMLElement).innerText) || clean(input.value) || clean(control.getAttribute('title')) || clean(control.querySelector('img[alt]')?.getAttribute('alt')));
  return {
    target: {
      tag,
      role: control.getAttribute('role') ?? undefined,
      type: tag === 'input' || tag === 'button' ? (input.type || '').toLowerCase() : undefined,
      autocomplete: control.getAttribute('autocomplete') ?? undefined,
      name: clean([control.getAttribute('name'), control.id, control.getAttribute('placeholder')].filter(Boolean).join(' ')),
      label,
      paymentForm: hasPayment(control.closest('form') ?? document),
    },
    page,
  };
}

const isProbe = (value: unknown): value is Probe => {
  const page = (value as Probe | undefined)?.page;
  return !!page && typeof page.paymentFields === 'boolean' && typeof page.checkoutPath === 'boolean';
};

export const hostOf = (url: string): string => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } };

/** Whether `host` is one of the task's sites or a subdomain of one. */
export function hostInSites(host: string, sites: readonly string[]): boolean {
  const bare = host.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  return sites.some((site) => bare === site || (site !== 'localhost' && !/^[\d.]+$|:/.test(site) && bare.endsWith(`.${site}`)));
}

export const stringList = (value: unknown): string[] | undefined => Array.isArray(value) && value.every((v) => typeof v === 'string') ? value as string[] : undefined;

/**
 * Opening an address outside the task's sites stops before anything loads.
 * (`findStop` covers acting on a page that is already somewhere else.)
 */
export function navigationStop(input: Record<string, unknown>): Stop | undefined {
  if (input.action !== 'navigate' && input.action !== 'tab_new') return undefined;
  const sites = stringList(input.sites);
  const host = typeof input.url === 'string' ? hostOf(input.url) : '';
  if (!sites || !host || hostInSites(host, sites) || stringList(input.confirmed)?.includes('site')) return undefined;
  return { kind: 'site', label: '', host };
}

/**
 * The stop this action must wait at, or undefined when it may run. A stop the
 * engine sent back in `confirmed` has been asked and agreed, so the next one
 * (if any) is returned instead: acting on another site first, then the step.
 */
export async function findStop(page: Page, input: Record<string, unknown>, refs: ReadonlyMap<string, { role: string; label: string }>): Promise<Stop | undefined> {
  const action = String(input.action);
  if (!GUARDED_ACTIONS.has(action)) return undefined;
  const confirmed = new Set(stringList(input.confirmed) ?? []);
  const host = hostOf(page.url());
  const sites = stringList(input.sites);
  if (sites && host && !hostInSites(host, sites) && !confirmed.has('site')) return { kind: 'site', label: '', host };
  const selector = typeof input.selector === 'string' && input.selector ? input.selector : undefined;
  const ref = isElementRef(selector) ? selector : undefined;
  // A page the probe cannot run in (a crashed or restricted one) is judged on
  // the action alone, which still stops scripts and anything a ref names.
  const answer: unknown = await page.evaluate(probeInPage, { selector: ref ? null : selector ?? null, focused: !selector }).catch(() => undefined);
  const probe = isProbe(answer) ? answer : { target: null, page: { paymentFields: false, checkoutPath: false } };
  let target = probe.target ?? undefined;
  let kind: Exclude<StopKind, 'site'> | undefined;
  if (ref) {
    const known = refs.get(ref);
    // The DOM is not reachable through a ref: go by what the snapshot said it
    // is, and treat the page's payment fields as its form's.
    target = { role: known?.role, label: known?.label ?? '', paymentForm: probe.page.paymentFields };
    // A ref the last snapshot did not list cannot be read. Where money can
    // be spent, pressing something unreadable is a payment until the person says otherwise.
    if (!known && (probe.page.paymentFields || probe.page.checkoutPath) && (action === 'click' || action === 'press')) kind = 'pay';
  }
  kind ??= classifyStop(input, target, probe.page);
  if (!kind || confirmed.has(kind)) return undefined;
  return { kind, label: (target?.label ?? '').slice(0, 120), host };
}
