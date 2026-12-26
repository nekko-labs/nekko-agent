import { randomInt } from "node:crypto";
import type { Db } from "./db.js";
import { DEFAULT_SETTINGS, type BillingSettings } from "./offers.js";

/** The monthly Pro price as Stripe has it; referral credits are sized from it, never from a number kept here. */
export type MonthlyPrice = () => Promise<{ amount: number; currency: string }>;

/**
 * Referrals. A paying account has a personal code (`r-` plus eight
 * letters or digits) and link. A new account arrives with a friend's code and
 * is attributed to it; when that account pays its first invoice the friend
 * gets Stripe customer balance credit, once, up to the yearly cap.
 * Terms (credit months, cap, prefix, trial for the new account) are server
 * settings (offers.ts); the credit amount is the monthly price from Stripe.
 */

// No 0/o/1/l/i: codes are read aloud and typed from a card or a screenshot.
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

export function newReferralCode(prefix = DEFAULT_SETTINGS.referral.prefix): string {
  let out = prefix;
  for (let i = 0; i < 8; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

/** True when a code looks like a referral code (so it is not looked up in the offers). */
export function isReferralCode(code: string | null, s: BillingSettings = DEFAULT_SETTINGS): boolean {
  return !!code && code.startsWith(s.referral.prefix) && code.length > s.referral.prefix.length + 3;
}

/** The account's own code, made on first use. */
export async function ensureReferralCode(db: Db, userId: string): Promise<string> {
  const have = await db.query<{ referral_code: string | null }>("select referral_code from users where id = $1", [userId]);
  if (have.rows[0]?.referral_code) return have.rows[0].referral_code;
  for (let i = 0; i < 5; i++) {
    const code = newReferralCode();
    try {
      await db.query("update users set referral_code = $2 where id = $1 and referral_code is null", [userId, code]);
    } catch {
      continue; // the unique index says someone has that code: draw another
    }
    const again = await db.query<{ referral_code: string | null }>("select referral_code from users where id = $1", [userId]);
    if (again.rows[0]?.referral_code) return again.rows[0].referral_code;
  }
  throw new Error("could not make a referral code");
}

export type Attribution = "attributed" | "already" | "self" | "unknown" | "disabled";

/**
 * Attributes an account to the friend whose code it arrived with. The first
 * attribution wins and stays; an account is never its own referrer; an
 * account that already paid (`paidBefore`, asked of Stripe) is not a new
 * customer; two accounts cannot have invited each other.
 */
export async function attribute(db: Db, userId: string, rawCode: string, s: BillingSettings = DEFAULT_SETTINGS, paidBefore: (userId: string) => Promise<boolean> = async () => false): Promise<Attribution> {
  const code = rawCode.trim().toLowerCase();
  if (!s.referral.enabled) return "disabled";
  if (!isReferralCode(code, s)) return "unknown";
  const ref = await db.query<{ id: string; referred_by: string | null }>("select id, referred_by from users where referral_code = $1", [code]);
  const referrer = ref.rows[0]?.id;
  if (!referrer) return "unknown";
  if (referrer === userId) return "self";
  const me = await db.query<{ referred_by: string | null; plan: string }>("select referred_by, plan from users where id = $1", [userId]);
  if (me.rows[0]?.referred_by) return "already";
  if (me.rows[0]?.plan !== "free") return "already";
  if (ref.rows[0].referred_by === userId) return "already";
  if (await paidBefore(userId)) return "already";
  const done = await db.query("update users set referred_by = $2, referred_at = now() where id = $1 and referred_by is null and id <> $2 returning id", [userId, referrer]);
  return done.rows.length ? "attributed" : "already";
}

export interface ReferralSummary {
  code: string;
  link: string;
  /** Accounts that arrived with this account's code. */
  referred: number;
  /** Of those, how many have paid and earned a credit. */
  credited: number;
  /** Credits earned in the last 365 days, against `capPerYear`. */
  creditedThisYear: number;
  capPerYear: number;
  /** What one credit is worth, in the smallest currency unit. */
  creditCents: number;
  /** What a referred friend gets. */
  friendTrialDays: number;
}

export async function summary(db: Db, userId: string, s: BillingSettings, monthly: MonthlyPrice): Promise<ReferralSummary> {
  const code = await ensureReferralCode(db, userId);
  const referred = await db.query<{ n: string }>("select count(*) as n from users where referred_by = $1", [userId]);
  const credits = await db.query<{ credited: string; year: string }>(
    `select count(*) filter (where status = 'credited') as credited,
            count(*) filter (where status = 'credited' and created_at > now() - interval '365 days') as year
       from referral_credits where referrer_id = $1`,
    [userId],
  );
  return {
    code,
    link: `${s.linkBase}${code}`,
    referred: Number(referred.rows[0].n),
    credited: Number(credits.rows[0].credited),
    creditedThisYear: Number(credits.rows[0].year),
    capPerYear: s.referral.capPerYear,
    creditCents: (await monthly()).amount * s.referral.referrerCreditMonths,
    friendTrialDays: s.referral.referredTrialDays,
  };
}

export interface CreditStripe {
  call<T>(method: "POST", path: string, form: Record<string, string>, idempotencyKey?: string): Promise<T>;
}

export type CreditResult = "none" | "credited" | "capped" | "skipped" | "already";

/**
 * Called for a paid invoice (amount > 0) of a Stripe customer. If that
 * customer's account was referred and this is the first such invoice, the
 * referrer's Stripe customer balance is credited. Safe to call twice for the
 * same invoice and for later invoices; a Stripe failure throws so the webhook
 * answers 500 and Stripe sends the event again (the pending row finishes it).
 */
export async function creditReferrer(db: Db, stripe: CreditStripe, customerId: string, invoiceId: string, s: BillingSettings, monthly: MonthlyPrice): Promise<CreditResult> {
  if (!s.referral.enabled) return "none";
  const who = await db.query<{ id: string; referred_by: string | null }>("select id, referred_by from users where stripe_customer_id = $1", [customerId]);
  const referred = who.rows[0];
  if (!referred?.referred_by) return "none";
  const referrerId = referred.referred_by;
  const price = await monthly();
  const cents = price.amount * s.referral.referrerCreditMonths;

  const referrer = await db.query<{ stripe_customer_id: string | null }>("select stripe_customer_id from users where id = $1", [referrerId]);
  const target = referrer.rows[0]?.stripe_customer_id ?? null;

  // The first paid invoice claims the row; every later call finds it. The cap
  // counts rows already claimed, so two invoices at once cannot both slip under it.
  const claimed = await db.transaction(async (tx) => {
    const existing = await tx.query<{ status: string }>("select status from referral_credits where referred_user_id = $1", [referred.id]);
    if (existing.rows[0]) return existing.rows[0].status === "pending" ? "retry" : "already";
    const used = await tx.query<{ n: string }>(
      "select count(*) as n from referral_credits where referrer_id = $1 and status in ('pending', 'credited') and created_at > now() - interval '365 days'",
      [referrerId],
    );
    const status = !target ? "skipped" : Number(used.rows[0].n) >= s.referral.capPerYear ? "capped" : "pending";
    await tx.query(
      "insert into referral_credits (referred_user_id, referrer_id, status, amount_cents, invoice_id) values ($1, $2, $3, $4, $5)",
      [referred.id, referrerId, status, status === "pending" ? cents : 0, invoiceId],
    );
    return status;
  });
  if (claimed === "already") return "already";
  if (claimed === "capped" || claimed === "skipped") return claimed;

  if (!target) return "skipped";
  // pending (new or retried): the idempotency key makes a repeat harmless.
  const txn = await stripe.call<{ id: string }>(
    "POST",
    `/v1/customers/${encodeURIComponent(target)}/balance_transactions`,
    {
      amount: String(-cents),
      currency: price.currency,
      description: `Referral credit: ${s.referral.referrerCreditMonths} month of Nekko Cloud Pro`,
      "metadata[referred_user_id]": referred.id,
    },
    `referral-credit:${referred.id}`,
  );
  await db.query("update referral_credits set status = 'credited', stripe_balance_txn = $2, credited_at = now() where referred_user_id = $1", [referred.id, txn.id]);
  return "credited";
}
