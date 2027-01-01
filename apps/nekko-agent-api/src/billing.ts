import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { authenticate, type Caller, type Plan } from "./auth.js";
import { page } from "./confirmations.js";
import type { Db } from "./db.js";
import { featuresFor, type Features } from "./features.js";
import type { LifecycleSink } from "./lifecycle-events.js";
import { attribute, creditReferrer, isReferralCode, summary } from "./referrals.js";
import { DEFAULT_SETTINGS, checkoutForm, normalizeCode, lookupOffer, appliedTrialDays, type Applied, type BillingSettings, type Interval } from "./offers.js";
import type { BillingProvider, StripeLikeProvider } from "./billing-provider.js";

/**
 * Plans and billing on Stripe (issue #2724). Checkout starts a subscription,
 * the Customer Portal manages or cancels it, and the signed webhook keeps
 * `users.plan` in step. Every route but the webhook and the return page is
 * hidden unless the `billing` switch is on for the caller (features.ts).
 * Hand-written against Stripe's REST API, like fly.ts: no SDK.
 */
export interface StripeConfig {
  secretKey: string;
  /** The webhook endpoint's signing secret (whsec_…). */
  webhookSecret: string;
  /** Stripe price id per paid plan; a plan without one can't be bought here. */
  prices: Partial<Record<Exclude<Plan, "free">, string>>;
  /** Stripe price id of the yearly price per paid plan. */
  yearly?: Partial<Record<Exclude<Plan, "free">, string>>;
  /** Trial and referral terms (offers.ts); the defaults have no trial and referrals off. */
  settings?: BillingSettings;
  fetch?: typeof fetch;
}

export class StripeError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export class Stripe {
  private readonly fetchImpl: typeof fetch;
  constructor(readonly cfg: StripeConfig) { this.fetchImpl = cfg.fetch ?? fetch; }

  async call<T = Record<string, unknown>>(method: "GET" | "POST" | "DELETE", path: string, form?: Record<string, string>, idempotencyKey?: string): Promise<T> {
    const body = form ? new URLSearchParams(form).toString() : undefined;
    const url = `https://api.stripe.com${path}${method === "GET" && body ? `?${body}` : ""}`;
    const res = await this.fetchImpl(url, {
      method,
      headers: {
        authorization: `Bearer ${this.cfg.secretKey}`,
        ...(method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {}),
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
      },
      body: method === "POST" ? body : undefined,
    });
    const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } } & T;
    // Stripe's message names the problem, never the key.
    if (!res.ok) throw new StripeError(res.status, String(json.error?.message ?? `Stripe answered ${res.status}`).slice(0, 200));
    return json;
  }

  /** Cancels every subscription at once and removes the customer. Already gone counts as done. */
  async deleteCustomer(id: string): Promise<void> {
    try {
      await this.call("DELETE", `/v1/customers/${encodeURIComponent(id)}`);
    } catch (e) {
      if (!(e instanceof StripeError && e.status === 404)) throw e;
    }
  }
}

/** Stripe-Signature: `t=<unix>,v1=<hex hmac of "t.body">[,v1=…]`, within five minutes. */
export function verifySignature(raw: Buffer, header: string | undefined, secret: string, nowSec = Date.now() / 1000, toleranceSec = 300): boolean {
  if (!header) return false;
  let t = "";
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2);
    if (k === "t") t = v ?? "";
    else if (k === "v1" && v) sigs.push(v);
  }
  if (!/^\d+$/.test(t) || Math.abs(nowSec - Number(t)) > toleranceSec) return false;
  const expected = createHmac("sha256", secret).update(`${t}.`).update(raw).digest();
  return sigs.some((s) => {
    const got = Buffer.from(s, "hex");
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

// Statuses that keep the plan: past_due is Stripe still retrying the card; it ends in canceled or unpaid.
const PAYING = new Set(["active", "trialing", "past_due"]);
const RANK: Record<Plan, number> = { free: 0, pro: 1, team: 2 };

interface Subscription { status: string; items: { data: { price: { id: string } }[] } }

/** The plan a customer's subscriptions pay for right now. */
export function planFromSubscriptions(subs: Subscription[], prices: StripeConfig["prices"], yearly: StripeConfig["yearly"] = {}): Plan {
  const byPrice = new Map([...Object.entries(prices), ...Object.entries(yearly)].map(([plan, price]) => [price, plan as Plan]));
  let best: Plan = "free";
  for (const s of subs) {
    if (!PAYING.has(s.status)) continue;
    for (const item of s.items?.data ?? []) {
      const plan = byPrice.get(item.price?.id);
      if (plan && RANK[plan] > RANK[best]) best = plan;
    }
  }
  return best;
}

/**
 * Sets the plan from what Stripe says now, not from the event: events arrive
 * out of order and twice, and this answer is the same either way.
 */
export async function syncCustomer(db: Db, stripe: Stripe, customerId: string): Promise<Plan> {
  const list = await stripe.call<{ data: Subscription[] }>("GET", "/v1/subscriptions", { customer: customerId, status: "all", limit: "20" });
  const plan = planFromSubscriptions(list.data, stripe.cfg.prices, stripe.cfg.yearly);
  await db.query("update users set plan = $1, updated_at = now() where stripe_customer_id = $2", [plan, customerId]);
  return plan;
}

interface Price { amount: number; currency: string; interval: string }

export function registerBilling(app: FastifyInstance, db: Db, stripe: Stripe, f: Features, publicUrl: string): void {
  const prices = new Map<string, { at: number; price: Price }>();
  async function price(id: string): Promise<Price> {
    const hit = prices.get(id);
    if (hit && hit.at > Date.now() - 60 * 60 * 1000) return hit.price;
    const p = await stripe.call<{ unit_amount: number; currency: string; recurring?: { interval: string } }>("GET", `/v1/prices/${encodeURIComponent(id)}`);
    const out = { amount: p.unit_amount, currency: p.currency, interval: p.recurring?.interval ?? "month" };
    prices.set(id, { at: Date.now(), price: out });
    return out;
  }

  const settings = stripe.cfg.settings ?? DEFAULT_SETTINGS;
  const visible = async (userId: string | null) => (await featuresFor(db, f, userId)).features.billing;

  /** Authenticated and billing switched on for this caller; otherwise answers and returns null. */
  async function gate(req: FastifyRequest, reply: FastifyReply): Promise<Caller | null> {
    reply.header("cache-control", "no-store");
    const caller = await authenticate(db, req);
    if (!caller) { reply.code(401).send({ error: "unauthenticated" }); return null; }
    if (!(await visible(caller.userId))) { reply.code(404).send({ error: "not-found" }); return null; }
    return caller;
  }

  async function customerFor(userId: string): Promise<string> {
    const { rows } = await db.query<{ email: string; stripe_customer_id: string | null }>("select email, stripe_customer_id from users where id = $1", [userId]);
    if (rows[0].stripe_customer_id) return rows[0].stripe_customer_id;
    // The idempotency key makes two checkouts at once create one customer.
    const c = await stripe.call<{ id: string }>("POST", "/v1/customers", { email: rows[0].email, "metadata[user_id]": userId }, `customer:${userId}`);
    await db.query("update users set stripe_customer_id = $2 where id = $1 and stripe_customer_id is null", [userId, c.id]);
    const again = await db.query<{ stripe_customer_id: string }>("select stripe_customer_id from users where id = $1", [userId]);
    return again.rows[0].stripe_customer_id;
  }

  /** Whether the customer ever had a subscription that started; a checkout that never completed does not count. */
  async function subscribedBefore(customer: string): Promise<boolean> {
    const list = await stripe.call<{ data: Subscription[] }>("GET", "/v1/subscriptions", { customer, status: "all", limit: "20" });
    return list.data.some((s) => s.status !== "incomplete" && s.status !== "incomplete_expired");
  }

  /** Whether the account ever paid an invoice (a trial's empty first invoice does not count). */
  async function paidBefore(userId: string): Promise<boolean> {
    const { rows } = await db.query<{ stripe_customer_id: string | null }>("select stripe_customer_id from users where id = $1", [userId]);
    const customer = rows[0]?.stripe_customer_id;
    if (!customer) return false;
    const list = await stripe.call<{ data: { amount_paid: number }[] }>("GET", "/v1/invoices", { customer, status: "paid", limit: "100" });
    return list.data.some((i) => i.amount_paid > 0);
  }

  /** What a code carried from a discount link or typed in the app is worth: a Stripe promotion code, or a friend's referral code. */
  async function resolveCode(raw: unknown, userId: string): Promise<{ status: "none" | "applied" | "unknown" | "inactive" | "expired"; applied?: Applied }> {
    if (raw === undefined || raw === null || raw === "") return { status: "none" };
    const code = normalizeCode(raw);
    if (isReferralCode(code, settings)) {
      // Attribution at checkout covers an account that never passed through the link's sign-up step.
      await attribute(db, userId, code as string, settings, paidBefore);
      const me = await db.query<{ referred_by: string | null }>("select referred_by from users where id = $1", [userId]);
      return me.rows[0]?.referred_by ? { status: "applied", applied: { code: code as string, kind: "referral" } } : { status: "unknown" };
    }
    const hit = await lookupOffer(stripe, raw);
    if (hit.status === "ok") return { status: "applied", applied: { code: hit.offer.code, kind: "offer", offer: hit.offer } };
    return { status: hit.status };
  }

  /** The monthly Pro price as Stripe has it, for sizing a referral credit. */
  const priceOf = async () => {
    const id = stripe.cfg.prices.pro;
    if (!id) throw new Error("STRIPE_PRICE_PRO is not set");
    return price(id);
  };

  const back = (result: string) => `${publicUrl}/v1/billing/return?result=${result}`;

  // Anonymous callers (the website's pricing page) see plans only once billing is on for everyone.
  app.get("/v1/billing/plans", async (req, reply) => {
    reply.header("cache-control", "no-store");
    const caller = req.headers.authorization ? await authenticate(db, req) : null;
    if (!(await visible(caller?.userId ?? null))) return reply.code(404).send({ error: "not-found" });
    const plans = [];
    for (const [id, priceId] of Object.entries(stripe.cfg.prices)) if (priceId) plans.push({ id, ...(await price(priceId)) });
    for (const [id, priceId] of Object.entries(stripe.cfg.yearly ?? {})) if (priceId) plans.push({ id, ...(await price(priceId)) });
    return { plans, trialDays: settings.trialDays };
  });

  // What a link or code is worth, for /go/<code> and the pricing page: only what Stripe (or a referral) says is valid right now.
  app.get("/v1/offers/:code", async (req, reply) => {
    reply.header("cache-control", "no-store");
    const caller = req.headers.authorization ? await authenticate(db, req) : null;
    if (!(await visible(caller?.userId ?? null))) return reply.code(404).send({ error: "not-found" });
    const code = normalizeCode((req.params as { code?: string }).code);
    if (!code) return reply.code(404).send({ valid: false });
    if (isReferralCode(code, settings)) {
      const { rows } = await db.query("select 1 from users where referral_code = $1", [code]);
      if (!rows.length) return reply.code(404).send({ valid: false });
      return { valid: true, kind: "referral", title: "A friend invited you", detail: settings.referral.referredTrialDays > 0 ? `${settings.referral.referredTrialDays} days of Pro free` : "" };
    }
    const hit = await lookupOffer(stripe, code);
    if (hit.status !== "ok") return reply.code(404).send({ valid: false });
    return { valid: true, kind: "offer", title: hit.offer.title, detail: hit.offer.detail };
  });

  app.post("/v1/billing/checkout", async (req, reply) => {
    const caller = await gate(req, reply);
    if (!caller) return reply;
    const body = (req.body ?? {}) as { plan?: unknown; interval?: unknown; code?: unknown };
    const plan = body.plan;
    if (body.interval !== undefined && body.interval !== "month" && body.interval !== "year") return reply.code(400).send({ error: "bad-interval" });
    const interval: Interval = body.interval === "year" ? "year" : "month";
    const known = typeof plan === "string" ? stripe.cfg.prices[plan as "pro" | "team"] : undefined;
    if (!known) return reply.code(400).send({ error: "bad-plan" });
    const priceId = interval === "year" ? stripe.cfg.yearly?.[plan as "pro" | "team"] : known;
    if (!priceId) return reply.code(400).send({ error: "bad-interval" });
    // One subscription per account: changing or cancelling it is the portal's job.
    if (caller.plan !== "free") return reply.code(409).send({ error: "already-subscribed", plan: caller.plan });
    const found = await resolveCode(body.code, caller.userId);
    const customer = await customerFor(caller.userId);
    // One trial per customer: subscribing again after canceling starts paid.
    const trialUsed = appliedTrialDays(found.applied, settings) > 0 && (await subscribedBefore(customer));
    const session = await stripe.call<{ url: string }>("POST", "/v1/checkout/sessions", checkoutForm({
      priceId,
      customer,
      userId: caller.userId,
      successUrl: back("done"),
      cancelUrl: back("canceled"),
      applied: found.applied,
      trialUsed,
    }, settings));
    // An unknown, inactive or expired code never blocks checkout: it just doesn't apply.
    return {
      url: session.url,
      trialDays: appliedTrialDays(found.applied, settings, trialUsed),
      offer: found.applied ? { code: found.applied.code, kind: found.applied.kind, title: found.applied.offer?.title ?? "Invited by a friend" } : null,
      codeStatus: found.status,
    };
  });

  // Invite friends: this account's code and link, and what it has earned.
  app.get("/v1/referrals/me", async (req, reply) => {
    const caller = await gate(req, reply);
    if (!caller) return reply;
    if (caller.plan === "free" || !settings.referral.enabled) return { eligible: false };
    return { eligible: true, ...(await summary(db, caller.userId, settings, priceOf)) };
  });

  // Attribution at sign-up: the app sends the code a friend's link left, once signed in.
  app.put("/v1/referrals/attribution", async (req, reply) => {
    const caller = await gate(req, reply);
    if (!caller) return reply;
    const code = (req.body as { code?: unknown } | undefined)?.code;
    if (typeof code !== "string") return reply.code(400).send({ error: "bad-code" });
    return { result: await attribute(db, caller.userId, code, settings, paidBefore) };
  });

  app.post("/v1/billing/portal", async (req, reply) => {
    const caller = await gate(req, reply);
    if (!caller) return reply;
    const { rows } = await db.query<{ stripe_customer_id: string | null }>("select stripe_customer_id from users where id = $1", [caller.userId]);
    // A plan set by hand has nothing to manage in Stripe.
    if (!rows[0]?.stripe_customer_id) return reply.code(409).send({ error: "no-billing-account" });
    const session = await stripe.call<{ url: string }>("POST", "/v1/billing_portal/sessions", { customer: rows[0].stripe_customer_id, return_url: back("managed") });
    return { url: session.url };
  });

  // Where Stripe sends the browser back to; the app picks the plan up on its next refresh.
  app.get("/v1/billing/return", async (req, reply) => {
    reply.type("text/html; charset=utf-8").header("cache-control", "no-store");
    const result = String((req.query as Record<string, unknown>).result ?? "");
    if (result === "done") return page("You're all set", "<p>Thanks for subscribing to Nekko Cloud. Head back to Nekko Agent: your plan shows there in a moment.</p>");
    if (result === "canceled") return page("Nothing was charged", "<p>You left checkout before paying. Head back to Nekko Agent whenever you're ready.</p>");
    return page("Billing updated", "<p>Head back to Nekko Agent: any change to your plan shows there in a moment.</p>");
  });

  // Stripe signs the exact bytes it sent, so this scope keeps JSON bodies raw.
  app.register(async (scope) => {
    scope.removeContentTypeParser("application/json");
    scope.addContentTypeParser("application/json", { parseAs: "buffer", bodyLimit: 512 * 1024 }, (_req, body, done) => done(null, body));
    scope.post("/v1/billing/webhook", async (req, reply) => {
      const raw = req.body as Buffer;
      if (!Buffer.isBuffer(raw) || !verifySignature(raw, req.headers["stripe-signature"] as string | undefined, stripe.cfg.webhookSecret)) {
        return reply.code(400).send({ error: "bad-signature" });
      }
      const event = JSON.parse(raw.toString("utf8")) as { type: string; data: { object: { id?: string; customer?: string; client_reference_id?: string; amount_paid?: number } } };
      const obj = event.data?.object ?? {};
      if (event.type === "checkout.session.completed" && obj.client_reference_id && obj.customer) {
        // Normally set when checkout started; this covers a customer made elsewhere.
        await db.query("update users set stripe_customer_id = $2 where id::text = $1 and stripe_customer_id is null", [obj.client_reference_id, obj.customer]);
      }
      if (obj.customer && (event.type === "checkout.session.completed" || event.type.startsWith("customer.subscription."))) {
        // A failure answers 500 and Stripe retries the event.
        const plan = await syncCustomer(db, stripe, obj.customer);
        req.log.info({ event: event.type, plan }, "billing event");
      }
      if (event.type === "invoice.paid" && obj.customer && obj.id && typeof obj.amount_paid === "number" && obj.amount_paid > 0) {
        // The referred account's first paid invoice credits whoever invited it; a failure answers 500 and Stripe retries.
        const result = await creditReferrer(db, stripe, obj.customer, obj.id, settings, priceOf);
        req.log.info({ event: event.type, referral: result }, "billing event");
      }
      return { received: true };
    });
  });
}

/**
 * StripeProvider wraps the existing Stripe class and registerBilling function,
 * implementing BillingProvider so server.ts can treat both paths uniformly.
 * Task J replaces this with a full Stripe-backed implementation of all the
 * in-app management routes (account, trial, payment-method, change, cancel, etc.).
 */
export class StripeProvider implements StripeLikeProvider {
  readonly mode = "stripe" as const;
  constructor(public readonly stripe: Stripe) {}

  async deleteCustomer(customerId: string): Promise<void> {
    return this.stripe.deleteCustomer(customerId);
  }

  /** Cancel by looking up the stripe_customer_id and deleting the Stripe customer. */
  async cancelBillingNow(userId: string, db: Db): Promise<void> {
    const { rows } = await db.query<{ stripe_customer_id: string | null }>(
      "select stripe_customer_id from users where id = $1", [userId],
    );
    const customerId = rows[0]?.stripe_customer_id;
    if (customerId) await this.stripe.deleteCustomer(customerId);
  }

  registerRoutes(app: FastifyInstance, db: Db, features: Features, publicUrl: string, _sink?: LifecycleSink): void {
    registerBilling(app, db, this.stripe, features, publicUrl);
  }
}
