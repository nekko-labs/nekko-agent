import { createHmac } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { issueToken } from "./auth.js";
import { Stripe } from "./billing.js";
import type { Db } from "./db.js";
import { migrate } from "./migrate.js";
import { attribute, isReferralCode, newReferralCode } from "./referrals.js";

const TERMS = { trialDays: 0, linkBase: "https://links.test/go/", referral: { enabled: true, prefix: "r-", referredTrialDays: 5, referrerCreditMonths: 1, capPerYear: 4 } };
import { buildServer } from "./server.js";
import { pgliteDb } from "./test-db.js";

const WHSEC = "whsec_test";
let db: Db;
let app: ReturnType<typeof buildServer>;
let calls: { method: string; path: string; body: string; idem?: string }[];
let balanceFails: boolean;
let customers: number;
/** What the fake Stripe answers for a customer's paid invoices. */
let paid: { amount_paid: number }[];

const fakeFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const headers = (init?.headers ?? {}) as Record<string, string>;
  calls.push({ method, path: url.pathname, body: method === "GET" ? url.search : String(init?.body ?? ""), idem: headers["idempotency-key"] });
  const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  if (method === "GET" && url.pathname === "/v1/prices/price_pro") return json(200, { unit_amount: 999, currency: "usd", recurring: { interval: "month" } });
  if (method === "GET" && url.pathname === "/v1/invoices") return json(200, { data: paid });
  if (method === "GET" && url.pathname === "/v1/subscriptions") return json(200, { data: [] });
  if (method === "POST" && url.pathname === "/v1/customers") return json(200, { id: `cus_new${++customers}` });
  if (method === "POST" && url.pathname === "/v1/checkout/sessions") return json(200, { url: "https://checkout.stripe.com/c/1" });
  if (method === "POST" && url.pathname.endsWith("/balance_transactions")) return balanceFails ? json(500, { error: { message: "down" } }) : json(200, { id: "cbtxn_1" });
  return json(404, { error: { message: "no route" } });
};

beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
  calls = [];
  balanceFails = false;
  paid = [];
  customers = 0;
  app = buildServer({ db, allowedOrigins: [], publicUrl: "https://api.test", stripe: new Stripe({ secretKey: "sk_test", webhookSecret: WHSEC, prices: { pro: "price_pro" }, settings: TERMS, fetch: fakeFetch }) });
  await db.query("insert into feature_flags (key, state) values ('billing', 'on')");
});
afterEach(async () => { await app.close(); await db.close(); });

let n = 0;
async function user(opts: { plan?: string; customer?: string | null } = {}) {
  const { rows } = await db.query<{ id: string }>("insert into users (email, plan, email_verified, stripe_customer_id) values ($1, $2, true, $3) returning id", [`u${++n}@example.com`, opts.plan ?? "free", opts.customer ?? null]);
  return { id: rows[0].id, token: await issueToken(db, rows[0].id) };
}
const call = (token: string, method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });

function invoicePaid(customer: string, id = "in_1", amount = 2000) {
  const t = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ type: "invoice.paid", data: { object: { id, customer, amount_paid: amount } } });
  const sig = createHmac("sha256", WHSEC).update(`${t}.${body}`).digest("hex");
  return app.inject({ method: "POST", url: "/v1/billing/webhook", payload: body, headers: { "content-type": "application/json", "stripe-signature": `t=${t},v1=${sig}` } });
}
const credits = async () => (await db.query<{ status: string; amount_cents: number }>("select status, amount_cents from referral_credits")).rows;
const balanceCalls = () => calls.filter((c) => c.path.endsWith("/balance_transactions"));

/** A referrer on Pro with a Stripe customer, and a friend who arrived with their code and has a Stripe customer. */
async function pair() {
  const referrer = await user({ plan: "pro", customer: "cus_referrer" });
  const code = (await call(referrer.token, "GET", "/v1/referrals/me")).json().code as string;
  const friend = await user({ customer: "cus_friend" });
  expect((await call(friend.token, "PUT", "/v1/referrals/attribution", { code })).json()).toEqual({ result: "attributed" });
  return { referrer, friend, code };
}

describe("a personal code and link", () => {
  it("is made for a paying account, stays the same, and counts what it earned", async () => {
    const free = await user();
    expect((await call(free.token, "GET", "/v1/referrals/me")).json()).toEqual({ eligible: false });
    const { referrer, code } = await pair();
    expect(isReferralCode(code)).toBe(true);
    const mine = (await call(referrer.token, "GET", "/v1/referrals/me")).json();
    expect(mine).toMatchObject({ eligible: true, code, link: `https://links.test/go/${code}`, referred: 1, credited: 0, creditedThisYear: 0, capPerYear: 4, creditCents: 999, friendTrialDays: 5 });
  });

  it("is hidden while billing is off", async () => {
    await db.query("delete from feature_flags");
    const u = await user({ plan: "pro" });
    expect((await call(u.token, "GET", "/v1/referrals/me")).statusCode).toBe(404);
  });

  it("tells the invite page whether a friend's code is real, with the terms from settings", async () => {
    const { code } = await pair();
    const anon = (url: string) => app.inject({ method: "GET", url });
    expect((await anon(`/v1/offers/${code}`)).json()).toEqual({ valid: true, kind: "referral", title: "A friend invited you", detail: "5 days of Pro free" });
    expect((await anon("/v1/offers/r-doesnotexist")).statusCode).toBe(404);
  });

  it("does nothing while referrals are switched off", async () => {
    await app.close();
    app = buildServer({ db, allowedOrigins: [], publicUrl: "https://api.test", stripe: new Stripe({ secretKey: "sk_test", webhookSecret: WHSEC, prices: { pro: "price_pro" }, fetch: fakeFetch }) });
    const u = await user({ plan: "pro" });
    expect((await call(u.token, "GET", "/v1/referrals/me")).json()).toEqual({ eligible: false });
    expect(await attribute(db, u.id, "r-abcdefgh")).toBe("disabled");
  });

  it("makes codes the site recognizes as invites", () => {
    expect(newReferralCode()).toMatch(/^r-[a-z2-9]{8}$/);
    expect(isReferralCode("test-code")).toBe(false);
    expect(isReferralCode(null)).toBe(false);
  });
});

describe("attribution", () => {
  it("never makes an account its own referrer, keeps the first referrer, and ignores unknown codes", async () => {
    const { referrer, code } = await pair();
    expect((await call(referrer.token, "PUT", "/v1/referrals/attribution", { code })).json()).toEqual({ result: "self" });
    expect((await db.query("select referred_by from users where id = $1", [referrer.id])).rows[0]).toEqual({ referred_by: null });

    const other = await user({ plan: "pro" });
    const otherCode = (await call(other.token, "GET", "/v1/referrals/me")).json().code;
    const second = await user();
    await attribute(db, second.id, code, TERMS);
    expect(await attribute(db, second.id, otherCode, TERMS)).toBe("already");
    expect((await db.query("select referred_by from users where id = $1", [second.id])).rows[0]).toEqual({ referred_by: referrer.id });
    expect(await attribute(db, second.id, "r-nonexist", TERMS)).toBe("unknown");
    expect(await attribute(db, second.id, "test-code", TERMS)).toBe("unknown");
    expect((await call(second.token, "PUT", "/v1/referrals/attribution", {})).statusCode).toBe(400);
    await expect(db.query("update users set referred_by = id where id = $1", [second.id])).rejects.toThrow();
  });

  it("does not attribute an account that already pays", async () => {
    const { code } = await pair();
    const paying = await user({ plan: "pro" });
    expect(await attribute(db, paying.id, code, TERMS)).toBe("already");
  });
});

describe("who counts as a new customer", () => {
  const invite = async (token: string, code: string) => (await call(token, "PUT", "/v1/referrals/attribution", { code })).json();

  it("refuses an account that paid before and is on Free again, not one that only had a trial", async () => {
    const { code } = await pair();
    const former = await user({ customer: "cus_former" });
    paid = [{ amount_paid: 0 }, { amount_paid: 2000 }];
    expect(await invite(former.token, code)).toEqual({ result: "already" });
    paid = [{ amount_paid: 0 }];
    expect(await invite(former.token, code)).toEqual({ result: "attributed" });
  });

  it("refuses two accounts inviting each other", async () => {
    const { referrer, friend } = await pair();
    await db.query("update users set plan = 'pro' where id = $1", [friend.id]);
    const back = (await call(friend.token, "GET", "/v1/referrals/me")).json().code as string;
    await db.query("update users set plan = 'free' where id = $1", [referrer.id]);
    expect(await invite(referrer.token, back)).toEqual({ result: "already" });
  });
});

describe("checkout with a friend's code", () => {
  it("gives the new account the referral trial and remembers who invited it", async () => {
    const referrer = await user({ plan: "pro", customer: "cus_r" });
    const code = (await call(referrer.token, "GET", "/v1/referrals/me")).json().code;
    const friend = await user();
    const r = await call(friend.token, "POST", "/v1/billing/checkout", { plan: "pro", code });
    expect(r.json()).toMatchObject({ trialDays: 5, codeStatus: "applied", offer: { code, kind: "referral" } });
    const session = new URLSearchParams(calls.find((c) => c.path === "/v1/checkout/sessions")!.body);
    expect(session.get("subscription_data[trial_period_days]")).toBe("5");
    expect((await db.query("select referred_by from users where id = $1", [friend.id])).rows[0]).toEqual({ referred_by: referrer.id });
  });

  it("falls back to the standard checkout for an unknown code or the account's own", async () => {
    const referrer = await user({ plan: "pro", customer: "cus_r" });
    const own = (await call(referrer.token, "GET", "/v1/referrals/me")).json().code;
    const stranger = await user();
    const r = await call(stranger.token, "POST", "/v1/billing/checkout", { plan: "pro", code: "r-doesnotexist" });
    expect(r.json()).toMatchObject({ trialDays: 0, codeStatus: "unknown", offer: null });
    // A Pro account cannot check out again; its own code never attributes it.
    expect(await attribute(db, referrer.id, own, TERMS)).toBe("self");
  });
});

describe("crediting the referrer", () => {
  it("credits one month to the referrer's Stripe balance on the friend's first paid invoice, once", async () => {
    const { referrer, friend } = await pair();
    expect((await invoicePaid("cus_friend", "in_1")).statusCode).toBe(200);
    expect(balanceCalls()).toHaveLength(1);
    const c = balanceCalls()[0];
    expect(c.path).toBe("/v1/customers/cus_referrer/balance_transactions");
    expect(c.idem).toBe(`referral-credit:${friend.id}`);
    const form = new URLSearchParams(c.body);
    expect(form.get("amount")).toBe("-999");
    expect(form.get("currency")).toBe("usd");
    expect(await credits()).toEqual([{ status: "credited", amount_cents: 999 }]);

    // The same event again, and the next month's invoice: no second credit.
    await invoicePaid("cus_friend", "in_1");
    await invoicePaid("cus_friend", "in_2");
    expect(balanceCalls()).toHaveLength(1);
    expect((await call(referrer.token, "GET", "/v1/referrals/me")).json()).toMatchObject({ credited: 1, creditedThisYear: 1 });
  });

  it("ignores a free-trial invoice and customers nobody referred", async () => {
    await pair();
    await invoicePaid("cus_friend", "in_0", 0);
    await user({ customer: "cus_loner" });
    await invoicePaid("cus_loner", "in_9");
    await invoicePaid("cus_unknown", "in_10");
    expect(balanceCalls()).toHaveLength(0);
    expect(await credits()).toEqual([]);
  });

  it("stops at the yearly cap, and remembers that the next friend was over it", async () => {
    const { referrer, friend } = await pair();
    for (let i = 0; i < 4; i++) {
      const f = await user();
      await db.query("insert into referral_credits (referred_user_id, referrer_id, status, amount_cents) values ($1, $2, 'credited', 999)", [f.id, referrer.id]);
    }
    await invoicePaid("cus_friend", "in_1");
    expect(balanceCalls()).toHaveLength(0);
    expect((await db.query("select status from referral_credits where referred_user_id = $1", [friend.id])).rows).toEqual([{ status: "capped" }]);
    await invoicePaid("cus_friend", "in_2");
    expect(balanceCalls()).toHaveLength(0);
  });

  it("counts only the last year toward the cap", async () => {
    const { referrer } = await pair();
    for (let i = 0; i < 4; i++) {
      const f = await user();
      await db.query("insert into referral_credits (referred_user_id, referrer_id, status, amount_cents, created_at) values ($1, $2, 'credited', 999, now() - interval '400 days')", [f.id, referrer.id]);
    }
    await invoicePaid("cus_friend", "in_1");
    expect(balanceCalls()).toHaveLength(1);
  });

  it("answers 500 when Stripe fails, and the retry credits once", async () => {
    await pair();
    balanceFails = true;
    expect((await invoicePaid("cus_friend", "in_1")).statusCode).toBe(500);
    expect(await credits()).toEqual([{ status: "pending", amount_cents: 999 }]);
    balanceFails = false;
    expect((await invoicePaid("cus_friend", "in_1")).statusCode).toBe(200);
    expect(await credits()).toEqual([{ status: "credited", amount_cents: 999 }]);
    await invoicePaid("cus_friend", "in_1");
    expect(balanceCalls()).toHaveLength(2); // the failed try and the retry; the third event found it done
  });

  it("skips a referrer with no Stripe customer", async () => {
    const referrer = await user({ plan: "pro" });
    const code = (await call(referrer.token, "GET", "/v1/referrals/me")).json().code;
    const friend = await user({ customer: "cus_f2" });
    await attribute(db, friend.id, code, TERMS);
    await invoicePaid("cus_f2", "in_1");
    expect(balanceCalls()).toHaveLength(0);
    expect(await credits()).toEqual([{ status: "skipped", amount_cents: 0 }]);
  });
});
