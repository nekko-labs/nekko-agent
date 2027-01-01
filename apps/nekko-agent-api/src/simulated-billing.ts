/**
 * Simulated billing provider (NEKKO_BILLING_PROVIDER=simulated).
 * Never accepts real card numbers. All test payment methods are named test tokens.
 * Shapes every object like Stripe's model so task J can swap in Stripe mechanically.
 *
 * Stripe mapping summary:
 *   sim_subscriptions  -> Stripe Subscription (with trial_period_days, payment_method_collection=if_required,
 *                         trial_settings.end_behavior.missing_payment_method=cancel)
 *   sim_payment_methods-> Stripe PaymentMethod (attached via SetupIntent)
 *   sim_invoices       -> Stripe Invoice (sequential number = invoice.number, finalized at period end)
 *   sim_billing_details-> Stripe Customer (name, email, tax_id, address)
 *   trial_email_hashes -> Stripe: no native equivalent; enforced by checking existing subscriptions
 *   earlyCardBonusDays -> Stripe: extend trial_end via stripe.subscriptions.update({trial_end: newTs})
 *   trial job          -> Stripe webhooks: customer.subscription.trial_will_end, invoice.payment_failed,
 *                         customer.subscription.updated (status=active/canceled)
 */

import { randomBytes, createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { authenticate, type Plan } from "./auth.js";
import type { Db } from "./db.js";
import { featuresFor, type Features } from "./features.js";
import type { LifecycleSink } from "./lifecycle-events.js";
import { noLifecycleSink } from "./lifecycle-events.js";
import { DEFAULT_SETTINGS, normalizeCode, type BillingSettings, type Interval } from "./offers.js";
import { validateTaxIdFormat, computeTax, displayPrice, EEA_AND_UK, VALID_COUNTRY_CODES } from "./tax.js";
import { deriveNotices, daysUntil, noticeConfigFromEnv, scheduleFor, DEFAULT_NOTICE_CONFIG, type NoticeConfig } from "./billing-notices.js";
import { renderInvoiceHtml, renderInvoicePdf } from "./invoice-renderer.js";
import type {
  BillingProvider, BillingAccount, BillingDetails, WalletId,
  ChangePreview, InvoiceSummary, InvoiceDetail,
  PaymentMethodSummary, TestMethodId, UpcomingInvoicePreview,
  WithdrawalInfo,
} from "./billing-provider.js";
import { TEST_METHODS, SIMULATED_WALLETS, WALLET_LABELS, describePaymentMethod } from "./billing-provider.js";

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export interface SimCatalog {
  /** Pro monthly price in minor units (e.g. 2000 = $20.00). */
  pro: { monthlyCents: number; yearlyCents: number; trialDays: number; currency: string };
  trial: { earlyCardBonusDays: number };
  tax: { collectingIn: (string | "EU")[]; consumerPricesIncludeTaxIn: (string | "EU")[] };
  offers?: Record<string, { title: string; detail: string; trialDays?: number }>;
}

/** Placeholder values used when no NEKKO_BILLING_SIM_CATALOG is set.
 *  These values are intentionally fake so nothing in the repo states a real price. */
const PLACEHOLDER_CATALOG: SimCatalog = {
  pro: { monthlyCents: 100, yearlyCents: 1000, trialDays: 7, currency: "usd" },
  trial: { earlyCardBonusDays: 0 },
  tax: { collectingIn: [], consumerPricesIncludeTaxIn: [] },
  offers: {},
};

export interface SimSettings {
  catalog: SimCatalog;
  billingSettings: BillingSettings;
  sellerName: string;
  sellerCountry: string;
  sellerAddress: Record<string, string>;
  sellerTaxRegistrations: Record<string, string>;
  /** Reminder schedules by region (configuration, see billing-notices.ts). */
  notices: NoticeConfig;
}

export function simSettingsFromEnv(
  env: Record<string, string | undefined> = process.env,
  catalogOverride?: SimCatalog,
): SimSettings {
  const catalog = catalogOverride ?? PLACEHOLDER_CATALOG;
  return {
    catalog,
    billingSettings: {
      ...DEFAULT_SETTINGS,
      trialDays: catalog.pro.trialDays,
      earlyCardBonusDays: catalog.trial.earlyCardBonusDays,
    },
    notices: env.NEKKO_BILLING_NOTICE_SCHEDULE ? noticeConfigFromEnv(env.NEKKO_BILLING_NOTICE_SCHEDULE) : DEFAULT_NOTICE_CONFIG,
    sellerName: env.NEKKO_SELLER_NAME ?? "Nekko Labs LLC",
    sellerCountry: env.NEKKO_SELLER_COUNTRY ?? "NL",
    sellerAddress: {
      country: env.NEKKO_SELLER_COUNTRY ?? "NL",
      city: env.NEKKO_SELLER_CITY ?? "",
      region: env.NEKKO_SELLER_REGION ?? "",
      postal: env.NEKKO_SELLER_POSTAL ?? "",
      line1: env.NEKKO_SELLER_LINE1 ?? "",
    },
    sellerTaxRegistrations: env.NEKKO_SELLER_TAX_REGISTRATIONS
      ? JSON.parse(env.NEKKO_SELLER_TAX_REGISTRATIONS) as Record<string, string>
      : {},
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const uid = () => randomBytes(12).toString("base64url");
const emailHash = (email: string) => createHash("sha256").update(email.toLowerCase()).digest("hex");

function requiresWaiver(country: string | null | undefined, isCompany: boolean | undefined): boolean {
  if (!country) return false;
  if (isCompany) return false;
  return EEA_AND_UK.has(country.toUpperCase());
}

/** Timestamps may come back as Date objects or strings depending on the driver. */
function isoOrNull(v: string | Date | null | undefined): string | null {
  return v ? new Date(v).toISOString() : null;
}

function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

function addMonths(date: Date, months: number): Date {
  const d = new Date(date);
  d.setMonth(d.getMonth() + months);
  return d;
}

function addYears(date: Date, years: number): Date {
  const d = new Date(date);
  d.setFullYear(d.getFullYear() + years);
  return d;
}

function periodEnd(start: Date, interval: Interval): Date {
  return interval === "year" ? addYears(start, 1) : addMonths(start, 1);
}

async function invoiceNumber(db: Db, year: number): Promise<string> {
  const sellerYear = `NL-${year}`;
  const { rows } = await db.query<{ next_number: number }>(
    `insert into invoice_counters (seller_year, next_number) values ($1, 2)
     on conflict (seller_year) do update set next_number = invoice_counters.next_number + 1
     returning next_number - 1 as next_number`,
    [sellerYear],
  );
  return `${sellerYear}-${String(rows[0].next_number).padStart(6, "0")}`;
}

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

interface SubRow {
  id: string; user_id: string; plan: string; status: string; interval: string;
  trial_ends_at: string | null; trial_ending_notified_at: string | null;
  current_period_start: string; current_period_end: string;
  cancel_at_period_end: boolean; canceled_at: string | null;
  early_card_bonus_granted: boolean; offer_code: string | null;
  retry_count: number; next_retry_at: string | null;
  age_confirmed_at: string | null;
  withdrawal_waiver_at: string | null; withdrawal_waiver_terms: string | null;
  renewal_reminder_sent_at: string | null;
  withdrawal_at: string | null; withdrawal_refund_minor: number | null;
  last_contract_change_at: string | null;
  created_at: string;
}

interface PmRow {
  id: string; user_id: string; brand: string; last4: string;
  exp_month: number; exp_year: number; test_method: string;
}

interface InvoiceRow {
  id: string; user_id: string | null; subscription_id: string | null;
  number: string | null; status: string; currency: string;
  subtotal_minor: number; tax_minor: number; total_minor: number;
  tax_rate: string | null; tax_jurisdiction: string | null; tax_wording: string | null;
  period_start: string | null; period_end: string | null;
  due_date: string | null; paid_at: string | null; voided_at: string | null;
  payment_method_brand: string | null; payment_method_last4: string | null;
  buyer_name: string | null; buyer_email: string | null;
  buyer_company: string | null; buyer_tax_id: string | null;
  buyer_address: Record<string, string> | null;
  seller_name: string | null; seller_address: Record<string, string> | null;
  seller_tax_registrations: Record<string, string> | null;
  created_at: string; updated_at: string;
}

interface LineRow {
  id: string; invoice_id: string; kind: string; description: string;
  amount_minor: number; period_start: string | null; period_end: string | null; sort_order: number;
}

interface DetailsRow {
  user_id: string; invoice_name: string | null; invoice_email: string | null;
  is_company: boolean; company_name: string | null;
  tax_id_type: string | null; tax_id_value: string | null;
  tax_id_vies_status: string | null; tax_id_verified_at: string | null;
  tax_id_verification_ref: string | null;
  address_line1: string | null; address_line2: string | null;
  address_city: string | null; address_region: string | null;
  address_postal: string | null; address_country: string | null;
}

// ---------------------------------------------------------------------------
// Core logic (pure, testable)
// ---------------------------------------------------------------------------

async function getSubscription(db: Db, userId: string): Promise<SubRow | null> {
  const { rows } = await db.query<SubRow>(
    "select * from sim_subscriptions where user_id = $1 and canceled_at is null",
    [userId],
  );
  return rows[0] ?? null;
}

async function getPaymentMethod(db: Db, userId: string): Promise<PmRow | null> {
  const { rows } = await db.query<PmRow>(
    "select * from sim_payment_methods where user_id = $1",
    [userId],
  );
  return rows[0] ?? null;
}

async function getDetails(db: Db, userId: string): Promise<DetailsRow | null> {
  const { rows } = await db.query<DetailsRow>(
    "select * from sim_billing_details where user_id = $1",
    [userId],
  );
  return rows[0] ?? null;
}

function pmSummary(pm: PmRow | null): PaymentMethodSummary | null {
  if (!pm) return null;
  return { brand: pm.brand, last4: pm.last4, expMonth: pm.exp_month, expYear: pm.exp_year, wallet: pmWallet(pm) };
}

/** The wallet a stored method came from, read from its test method. */
function pmWallet(pm: PmRow | null): WalletId | null {
  return TEST_METHODS[pm?.test_method as TestMethodId]?.wallet ?? null;
}

/** What a receipt says the buyer paid with: the card brand, with the wallet in front when there is one. */
function receiptBrand(pm: PmRow): string {
  const wallet = pmWallet(pm);
  return wallet ? `${WALLET_LABELS[wallet]} (${pm.brand})` : pm.brand;
}

/** Stores (or replaces) the account's one payment method from a named test method. */
async function savePaymentMethod(q: Pick<Db, "query">, userId: string, testId: TestMethodId): Promise<string> {
  const tm = TEST_METHODS[testId];
  const id = uid();
  await q.query(
    `insert into sim_payment_methods (id, user_id, brand, last4, exp_month, exp_year, test_method)
     values ($1,$2,$3,$4,$5,$6,$7)
     on conflict (user_id) do update set id=$1, brand=$3, last4=$4, exp_month=$5, exp_year=$6, test_method=$7, created_at=now()`,
    [id, userId, tm.brand, tm.last4, tm.expMonth, tm.expYear, testId],
  );
  return id;
}

function detailsToPublic(d: DetailsRow | null): BillingDetails | null {
  if (!d) return null;
  const viesStatus = d.tax_id_vies_status as "verified" | "invalid" | "pending" | null;
  return {
    invoiceName: d.invoice_name, invoiceEmail: d.invoice_email,
    isCompany: d.is_company, companyName: d.company_name,
    taxIdType: d.tax_id_type, taxIdValue: d.tax_id_value,
    taxIdViesStatus: viesStatus ?? null,
    taxIdVerifiedAt: d.tax_id_verified_at ?? null,
    addressLine1: d.address_line1, addressLine2: d.address_line2,
    addressCity: d.address_city, addressRegion: d.address_region,
    addressPostal: d.address_postal, addressCountry: d.address_country,
  };
}

// ---------------------------------------------------------------------------
// VIES check helper
// ---------------------------------------------------------------------------

/**
 * Calls the EU Commission VIES REST API to verify an EU VAT number.
 * Returns 'verified', 'invalid', or 'pending' (when VIES is unreachable).
 * Never throws; never logs the VAT number.
 * Returns { status, consultationNumber }.
 */
async function checkVies(
  countryCode: string,
  vatNumber: string,
): Promise<{ status: "verified" | "invalid" | "pending"; consultationNumber: string | null }> {
  // Extract the numeric/alphanumeric part after the 2-letter country prefix.
  const normalized = vatNumber.trim().toUpperCase().replace(/[\s.-]/g, "");
  const cc = normalized.slice(0, 2);
  const number = normalized.slice(2);

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000); // 5-second timeout
    const resp = await fetch("https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number", {
      method: "POST",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({ countryCode: cc, vatNumber: number }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!resp.ok) {
      // 4xx responses from VIES (e.g. country not in EU) → treat as pending rather than invalid
      // to avoid false negatives on API errors.
      return { status: "pending", consultationNumber: null };
    }

    const json = await resp.json() as { valid?: boolean; requestIdentifier?: string };
    if (typeof json.valid !== "boolean") {
      return { status: "pending", consultationNumber: null };
    }
    return {
      status: json.valid ? "verified" : "invalid",
      consultationNumber: json.requestIdentifier ?? null,
    };
  } catch {
    // Network error, timeout, DNS failure, etc. → pending so we can retry later.
    return { status: "pending", consultationNumber: null };
  }
}

// ---------------------------------------------------------------------------
// Withdrawal window helper
// ---------------------------------------------------------------------------

const WITHDRAWAL_WINDOW_DAYS = 14;

/**
 * Computes the withdrawal info for an EU/EEA/GB non-company subscriber.
 * Returns null when not applicable (outside the region, is a company, or no subscription).
 */
function withdrawalInfo(
  sub: SubRow | null,
  details: DetailsRow | null,
): WithdrawalInfo | null {
  if (!sub || sub.withdrawal_at || sub.status === "canceled") return null;
  if (!requiresWaiver(details?.address_country, details?.is_company)) return null;

  // The 14-day window runs from the most recent contract event.
  const contractStart = new Date(
    (sub as SubRow & { last_contract_change_at?: string | null }).last_contract_change_at
      ?? sub.created_at,
  );
  const windowEnd = addDays(contractStart, WITHDRAWAL_WINDOW_DAYS);
  const now = new Date();

  if (now >= windowEnd) return { eligible: false, until: windowEnd.toISOString() };
  return { eligible: true, until: windowEnd.toISOString() };
}

/** Snap seller details from environment settings. */
function sellerSnapshot(s: SimSettings) {
  return {
    name: s.sellerName,
    address: s.sellerAddress,
    taxRegistrations: s.sellerTaxRegistrations,
  };
}

/** Snap buyer details from billing details row + user email. */
function buyerSnapshot(d: DetailsRow | null, email: string) {
  return {
    name: d?.invoice_name ?? null,
    email: d?.invoice_email ?? email,
    company: d?.company_name ?? null,
    taxId: d?.tax_id_value ? `${d.tax_id_type ?? ""}: ${d.tax_id_value}` : null,
    address: d ? {
      line1: d.address_line1, line2: d.address_line2,
      city: d.address_city, region: d.address_region,
      postal: d.address_postal, country: d.address_country,
    } : null,
  };
}

/** The tax on an amount for this buyer. Invoices, the next charge and change previews all ask here, so a quote is what gets charged. */
function taxFor(details: DetailsRow | null, settings: SimSettings, amountMinor: number) {
  return computeTax({
    buyerCountry: details?.address_country,
    taxIdType: details?.tax_id_type,
    taxIdValue: details?.tax_id_value,
    taxIdVerified: details?.tax_id_vies_status === "verified" ? true : details?.tax_id_vies_status === "invalid" ? false : null,
    collectingIn: settings.catalog.tax.collectingIn,
    consumerPricesIncludeTaxIn: settings.catalog.tax.consumerPricesIncludeTaxIn,
    sellerCountry: settings.sellerCountry,
    displayedPriceMinor: amountMinor,
  });
}

/** Create and immediately finalize a paid invoice for a subscription period. */
async function createAndPayInvoice(
  db: Db, userId: string, email: string, sub: SubRow,
  amountMinor: number, currency: string,
  pm: PmRow, settings: SimSettings,
  extraLines: { kind: string; description: string; amount_minor: number }[] = [],
  now: Date = new Date(),
  /** The billing details a quote was checked against, so the invoice can't use newer ones. */
  quotedFor?: DetailsRow | null,
): Promise<InvoiceRow> {
  const { rows: userRows } = await db.query<{ email: string }>("select email from users where id = $1", [userId]);
  const userEmail = userRows[0]?.email ?? email;
  const details = quotedFor !== undefined ? quotedFor : await getDetails(db, userId);
  const buyer = buyerSnapshot(details, userEmail);
  const seller = sellerSnapshot(settings);

  const taxResult = taxFor(details, settings, amountMinor);

  const number = await invoiceNumber(db, now.getFullYear());
  const id = uid();

  await db.query(
    `insert into sim_invoices (id, user_id, subscription_id, number, status, currency,
       subtotal_minor, tax_minor, total_minor, tax_rate, tax_jurisdiction, tax_wording,
       period_start, period_end, paid_at,
       payment_method_brand, payment_method_last4,
       buyer_name, buyer_email, buyer_company, buyer_tax_id, buyer_address,
       seller_name, seller_address, seller_tax_registrations)
     values ($1,$2,$3,$4,'paid',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
    [
      id, userId, sub.id, number, currency,
      taxResult.subtotalMinor, taxResult.taxMinor, taxResult.totalMinor,
      taxResult.rate || null, taxResult.jurisdictionName || null, taxResult.reverseChargeWording,
      sub.current_period_start, sub.current_period_end, now.toISOString(),
      receiptBrand(pm), pm.last4,
      buyer.name, buyer.email, buyer.company, buyer.taxId,
      buyer.address ? JSON.stringify(buyer.address) : null,
      seller.name, JSON.stringify(seller.address), JSON.stringify(seller.taxRegistrations),
    ],
  );

  const lineId = uid();
  const periodDesc = `Nekko Cloud Pro (${sub.interval === "year" ? "annual" : "monthly"})`;
  await db.query(
    "insert into sim_invoice_lines (id, invoice_id, kind, description, amount_minor, period_start, period_end, sort_order) values ($1,$2,'plan',$3,$4,$5,$6,0)",
    [lineId, id, periodDesc, taxResult.subtotalMinor, sub.current_period_start, sub.current_period_end],
  );
  for (let i = 0; i < extraLines.length; i++) {
    await db.query(
      "insert into sim_invoice_lines (id, invoice_id, kind, description, amount_minor, sort_order) values ($1,$2,$3,$4,$5,$6)",
      [uid(), id, extraLines[i].kind, extraLines[i].description, extraLines[i].amount_minor, i + 1],
    );
  }

  const { rows } = await db.query<InvoiceRow>("select * from sim_invoices where id = $1", [id]);
  return rows[0];
}

// ---------------------------------------------------------------------------
// SimulatedBillingProvider
// ---------------------------------------------------------------------------

export class SimulatedBillingProvider implements BillingProvider {
  readonly mode = "simulated" as const;

  constructor(private readonly settings: SimSettings) {}

  async cancelBillingNow(userId: string, db: Db): Promise<void> {
    await db.query(
      `update sim_subscriptions set status = 'canceled', canceled_at = now(), cancel_at_period_end = false, updated_at = now()
       where user_id = $1 and canceled_at is null`,
      [userId],
    );
    await db.query("update users set plan = 'free', updated_at = now() where id = $1", [userId]);
  }

  /**
   * Runs the hourly trial lifecycle job. Testable: accepts a clock.
   * - Trials ending in 3 days: fire trial_ending event (once).
   * - Trials that have ended: with PM -> charge -> trial_converted; without PM -> free -> trial_expired.
   * - past_due invoices past retry schedule: drop to free.
   */
  async runTrialJob(db: Db, sink: LifecycleSink = noLifecycleSink, now: Date = new Date()): Promise<void> {
    // --- Notify trials ending in 3 days (once) ---
    // The window is per billing country (settings.notices), so a region with its own rules is switched on by configuration.
    const { rows: trialing } = await db.query<SubRow & { email: string; country: string | null }>(
      `select s.*, u.email, d.address_country as country from sim_subscriptions s join users u on u.id = s.user_id
       left join sim_billing_details d on d.user_id = s.user_id
       where s.status = 'trialing' and s.trial_ends_at > $1 and s.trial_ending_notified_at is null`,
      [now.toISOString()],
    );
    const endingSoon = trialing.filter((s) =>
      new Date(s.trial_ends_at!) <= addDays(now, scheduleFor(this.settings.notices, s.country).trialEndingEmailDays));
    for (const sub of endingSoon as (SubRow & { email: string })[]) {
      // A trial the person already canceled ends without a charge, so no reminder of one goes out.
      if (sub.cancel_at_period_end) {
        await db.query("update sim_subscriptions set trial_ending_notified_at = $1 where id = $2", [now.toISOString(), sub.id]);
        continue;
      }
      const pm = await getPaymentMethod(db, sub.user_id);
      const { monthlyCents, yearlyCents, currency } = this.settings.catalog.pro;
      const chargeAmount = sub.interval === "year" ? yearlyCents : monthlyCents;
      await sink({ kind: "trial_ending", userId: sub.user_id, email: sub.email,
        key: sub.trial_ends_at!, data: {
          trialEndsAt: sub.trial_ends_at,
          hasPaymentMethod: !!pm,
          ...(pm ? { brand: pm.brand, last4: pm.last4, wallet: pmWallet(pm) } : {}),
          // Days left, so the subject follows the configured schedule and never a fixed number.
          daysLeft: daysUntil(sub.trial_ends_at!, now),
          // The early-card bonus is offered once, and only to a trial with no method.
          bonusDays: !pm && !sub.early_card_bonus_granted ? this.settings.catalog.trial.earlyCardBonusDays : 0,
          // Required by California ARL: first charge date, amount and currency must be in trial_ending.
          firstChargeAt: sub.trial_ends_at,
          amountMinor: chargeAmount,
          currency,
        } }).catch(() => {});
      await db.query("update sim_subscriptions set trial_ending_notified_at = $1 where id = $2",
        [now.toISOString(), sub.id]);
    }

    // --- Renewal reminder for annual subscriptions (30 days before renewal; California ARL requires 15-60 days) ---
    // Window: renewal is in the future but no more than 30 days away. Idempotent via renewal_reminder_sent_at.
    const { rows: yearly } = await db.query<SubRow & { email: string; country: string | null }>(
      `select s.*, u.email, d.address_country as country from sim_subscriptions s join users u on u.id = s.user_id
       left join sim_billing_details d on d.user_id = s.user_id
       where s.status = 'active' and s.interval = 'year' and s.cancel_at_period_end = false
         and s.current_period_end > $1 and s.renewal_reminder_sent_at is null`,
      [now.toISOString()],
    );
    const upcomingRenewals = yearly.filter((s) =>
      new Date(s.current_period_end) <= addDays(now, scheduleFor(this.settings.notices, s.country).renewalReminderDays));
    for (const sub of upcomingRenewals as (SubRow & { email: string })[]) {
      const { yearlyCents, currency } = this.settings.catalog.pro;
      await sink({ kind: "renewal_reminder", userId: sub.user_id, email: sub.email,
        // One per period: the period end is part of the key, so next year's reminder is not skipped.
        key: `${sub.id}:${new Date(sub.current_period_end).toISOString().slice(0, 10)}`, data: {
          renewalAt: sub.current_period_end,
          amountMinor: yearlyCents,
          currency,
        } }).catch(() => {});
      await db.query("update sim_subscriptions set renewal_reminder_sent_at = $1 where id = $2",
        [now.toISOString(), sub.id]);
    }

    // --- Convert or expire trials that have ended ---
    const { rows: ended } = await db.query<SubRow>(
      `select s.*, u.email from sim_subscriptions s join users u on u.id = s.user_id
       where s.status = 'trialing' and s.trial_ends_at <= $1`,
      [now.toISOString()],
    );
    for (const sub of ended as (SubRow & { email: string })[]) {
      const pm = await getPaymentMethod(db, sub.user_id);
      const { monthlyCents, yearlyCents, currency } = this.settings.catalog.pro;
      const amount = sub.interval === "year" ? yearlyCents : monthlyCents;
      const newPeriodStart = new Date(sub.trial_ends_at ?? now);
      const newPeriodEnd = periodEnd(newPeriodStart, sub.interval as Interval);

      if (sub.cancel_at_period_end) {
        // The trial was canceled: nothing is charged, the account moves to Free and says so.
        await db.query(
          `update sim_subscriptions set status = 'canceled', canceled_at = $1, updated_at = $1 where id = $2`,
          [now.toISOString(), sub.id],
        );
        await db.query("update users set plan = 'free', updated_at = $1 where id = $2", [now.toISOString(), sub.user_id]);
        await sink({ kind: "subscription_ended", userId: sub.user_id, email: sub.email,
          key: sub.id, data: { reason: "canceled", endedAt: now.toISOString() } }).catch(() => {});
      } else if (pm && TEST_METHODS[pm.test_method as TestMethodId]?.declines === false) {
        // Convert: advance subscription, create invoice.
        await db.query(
          `update sim_subscriptions set status = 'active', trial_ends_at = null,
             current_period_start = $1, current_period_end = $2, updated_at = $3 where id = $4`,
          [newPeriodStart.toISOString(), newPeriodEnd.toISOString(), now.toISOString(), sub.id],
        );
        await db.query("update users set plan = 'pro', updated_at = $1 where id = $2", [now.toISOString(), sub.user_id]);
        const updatedSub = { ...sub, current_period_start: newPeriodStart.toISOString(), current_period_end: newPeriodEnd.toISOString() };
        const inv = await createAndPayInvoice(db, sub.user_id, sub.email, updatedSub, amount, currency, pm, this.settings, [], now);
        await sink({ kind: "trial_converted", userId: sub.user_id, email: sub.email,
          key: inv.id, data: { invoiceId: inv.id, total: inv.total_minor, currency } }).catch(() => {});
        await sink({ kind: "invoice_paid", userId: sub.user_id, email: sub.email,
          key: inv.id, data: { invoiceId: inv.id, number: inv.number, total: inv.total_minor, currency } }).catch(() => {});
      } else if (pm && TEST_METHODS[pm.test_method as TestMethodId]?.declines === true) {
        // Card declined on first charge: go past_due (access continues), schedule a retry.
        const nextRetryAt = addDays(now, 3).toISOString();
        await db.query(
          `update sim_subscriptions set status = 'past_due', trial_ends_at = null,
             current_period_start = $1, current_period_end = $2,
             retry_count = 1, next_retry_at = $3, updated_at = $4
           where id = $5`,
          [newPeriodStart.toISOString(), newPeriodEnd.toISOString(), nextRetryAt, now.toISOString(), sub.id],
        );
        await sink({ kind: "payment_failed", userId: sub.user_id, email: sub.email,
          key: `${sub.id}:${newPeriodEnd.toISOString().slice(0, 10)}:1`, data: { invoiceId: null, total: amount, currency, nextRetryAt, attempt: 1, final: false } }).catch(() => {});
      } else {
        // No card at trial end: expire, drop to free.
        await db.query(
          `update sim_subscriptions set status = 'canceled', canceled_at = $1, updated_at = $1 where id = $2`,
          [now.toISOString(), sub.id],
        );
        await db.query("update users set plan = 'free', updated_at = $1 where id = $2", [now.toISOString(), sub.user_id]);
        await sink({ kind: "trial_expired", userId: sub.user_id, email: sub.email,
          key: sub.id, data: { trialEndsAt: sub.trial_ends_at } }).catch(() => {});
      }
    }

    // --- Renew or end subscriptions whose period has run out ---
    const { rows: due } = await db.query<SubRow & { email: string }>(
      `select s.*, u.email from sim_subscriptions s join users u on u.id = s.user_id
       where s.status = 'active' and s.current_period_end <= $1`,
      [now.toISOString()],
    );
    for (const sub of due) {
      if (sub.cancel_at_period_end) {
        // Canceled earlier: the period ran out, so the account moves to Free.
        await db.query("update sim_subscriptions set status = 'canceled', canceled_at = $1, updated_at = $1 where id = $2",
          [now.toISOString(), sub.id]);
        await db.query("update users set plan = 'free', updated_at = $1 where id = $2", [now.toISOString(), sub.user_id]);
        await sink({ kind: "subscription_ended", userId: sub.user_id, email: sub.email,
          key: sub.id, data: { reason: "canceled", endedAt: now.toISOString() } }).catch(() => {});
        continue;
      }
      const pm = await getPaymentMethod(db, sub.user_id);
      const { monthlyCents, yearlyCents, currency } = this.settings.catalog.pro;
      const amount = sub.interval === "year" ? yearlyCents : monthlyCents;
      const start = new Date(sub.current_period_end);
      const end = periodEnd(start, sub.interval as Interval);
      if (pm && TEST_METHODS[pm.test_method as TestMethodId]?.declines === false) {
        await db.query(
          `update sim_subscriptions set current_period_start = $1, current_period_end = $2,
             renewal_reminder_sent_at = null, updated_at = $3 where id = $4`,
          [start.toISOString(), end.toISOString(), now.toISOString(), sub.id],
        );
        const renewed = { ...sub, current_period_start: start.toISOString(), current_period_end: end.toISOString() };
        const inv = await createAndPayInvoice(db, sub.user_id, sub.email, renewed, amount, currency, pm, this.settings, [], now);
        await sink({ kind: "invoice_paid", userId: sub.user_id, email: sub.email,
          key: inv.id, data: { invoiceId: inv.id, number: inv.number, total: inv.total_minor, currency } }).catch(() => {});
      } else {
        // The charge failed: past due, access continues, the retries start.
        const nextRetryAt = addDays(now, 3).toISOString();
        await db.query(
          `update sim_subscriptions set status = 'past_due', current_period_start = $1, current_period_end = $2,
             retry_count = 1, next_retry_at = $3, renewal_reminder_sent_at = null, updated_at = $4 where id = $5`,
          [start.toISOString(), end.toISOString(), nextRetryAt, now.toISOString(), sub.id],
        );
        await sink({ kind: "payment_failed", userId: sub.user_id, email: sub.email,
          key: `${sub.id}:${end.toISOString().slice(0, 10)}:1`, data: { invoiceId: null, total: amount, currency, nextRetryAt, attempt: 1, final: false } }).catch(() => {});
      }
    }

    // --- Process past_due invoices: retry or give up ---
    const { rows: pastDue } = await db.query<SubRow>(
      `select s.*, u.email from sim_subscriptions s join users u on u.id = s.user_id
       where s.status = 'past_due' and (s.next_retry_at is null or s.next_retry_at <= $1)`,
      [now.toISOString()],
    );
    for (const sub of pastDue as (SubRow & { email: string })[]) {
      const pm = await getPaymentMethod(db, sub.user_id);
      if (pm && TEST_METHODS[pm.test_method as TestMethodId]?.declines === false && sub.retry_count < 3) {
        // Retry succeeds: recover.
        const { monthlyCents, yearlyCents, currency } = this.settings.catalog.pro;
        const amount = sub.interval === "year" ? yearlyCents : monthlyCents;
        const updatedSub = { ...sub, current_period_start: sub.current_period_start, current_period_end: sub.current_period_end };
        const inv = await createAndPayInvoice(db, sub.user_id, sub.email, updatedSub, amount, currency, pm, this.settings, [], now);
        await db.query(
          "update sim_subscriptions set status = 'active', retry_count = 0, next_retry_at = null, updated_at = $1 where id = $2",
          [now.toISOString(), sub.id],
        );
        await db.query("update users set plan = 'pro', updated_at = $1 where id = $2", [now.toISOString(), sub.user_id]);
        await sink({ kind: "invoice_paid", userId: sub.user_id, email: sub.email,
          key: inv.id, data: { invoiceId: inv.id, number: inv.number, total: inv.total_minor, currency } }).catch(() => {});
      } else if (sub.retry_count >= 3) {
        // Retries exhausted: drop to free.
        await db.query("update sim_subscriptions set status = 'canceled', canceled_at = $1, updated_at = $1 where id = $2",
          [now.toISOString(), sub.id]);
        await db.query("update users set plan = 'free', updated_at = $1 where id = $2", [now.toISOString(), sub.user_id]);
        await sink({ kind: "subscription_ended", userId: sub.user_id, email: sub.email,
          key: sub.id, data: { reason: "payment_failed", endedAt: now.toISOString() } }).catch(() => {});
      } else {
        // Card still declines, or there is none to charge: increment retry, reschedule, fire payment_failed again.
        const { monthlyCents, yearlyCents, currency } = this.settings.catalog.pro;
        const amount = sub.interval === "year" ? yearlyCents : monthlyCents;
        const nextRetryAt = addDays(now, 3).toISOString();
        await db.query(
          "update sim_subscriptions set retry_count = retry_count + 1, next_retry_at = $1, updated_at = $2 where id = $3",
          [nextRetryAt, now.toISOString(), sub.id],
        );
        // One email per attempt: the attempt number is part of the key.
        await sink({ kind: "payment_failed", userId: sub.user_id, email: sub.email,
          key: `${sub.id}:${new Date(sub.current_period_end).toISOString().slice(0, 10)}:${sub.retry_count + 1}`,
          // The third failure is the last: nothing is tried after it, so the email says what happens instead.
          data: { invoiceId: null, total: amount, currency, nextRetryAt, attempt: sub.retry_count + 1, final: sub.retry_count + 1 >= 3 } }).catch(() => {});
      }
    }
  }

  registerRoutes(app: FastifyInstance, db: Db, features: Features, publicUrl: string, sink: LifecycleSink = noLifecycleSink): void {
    const settings = this.settings;
    const catalog = settings.catalog;

    const visible = async (userId: string | null) => (await featuresFor(db, features, userId)).features.billing;

    async function gate(req: FastifyRequest, reply: FastifyReply) {
      reply.header("cache-control", "no-store");
      const caller = await authenticate(db, req);
      if (!caller) { reply.code(401).send({ error: "unauthenticated" }); return null; }
      if (!(await visible(caller.userId))) { reply.code(404).send({ error: "not-found" }); return null; }
      return caller;
    }

    // Consumer-facing prices for a country: tax included where the law asks for it, with the label.
    // Null when no country is known. Used by the account answer and by the country preview below.
    function displayPricesFor(country: string | null) {
      if (!country) return null;
      const one = (amount: number) => {
        const d = displayPrice(amount, country, catalog.tax.collectingIn, catalog.tax.consumerPricesIncludeTaxIn, settings.sellerCountry);
        return { amountMinor: d.amountMinor, currency: catalog.pro.currency, taxIncluded: d.taxIncluded, taxLabel: d.taxLabel };
      };
      return { monthly: one(catalog.pro.monthlyCents), yearly: one(catalog.pro.yearlyCents) };
    }

    function previewFor(raw: unknown): { country: string; display: ReturnType<typeof displayPricesFor>; requiresWithdrawalWaiver: boolean } | Record<string, never> {
      if (typeof raw !== "string") return {};
      const country = raw.trim().toUpperCase();
      if (!VALID_COUNTRY_CODES.has(country)) return {};
      return { country, display: displayPricesFor(country), requiresWithdrawalWaiver: requiresWaiver(country, false) };
    }

    // ---- GET /v1/billing/account ----
    app.get("/v1/billing/account", async (req, reply) => {
      const caller = await gate(req, reply);
      if (!caller) return reply;
      const sub = await getSubscription(db, caller.userId);
      const pm = await getPaymentMethod(db, caller.userId);
      const details = await getDetails(db, caller.userId);

      const hasEarlyBonusAvailable = !!sub && sub.status === "trialing"
        && !sub.early_card_bonus_granted && !pm
        && catalog.trial.earlyCardBonusDays > 0;

      let upcoming: UpcomingInvoicePreview | null = null;
      if (sub && (sub.status === "trialing" || sub.status === "active") && pm) {
        const amount = sub.interval === "year" ? catalog.pro.yearlyCents : catalog.pro.monthlyCents;
        const taxRes = taxFor(details, settings, amount);
        const dueDate = sub.status === "trialing" ? sub.trial_ends_at : sub.current_period_end;
        upcoming = { subtotalMinor: taxRes.subtotalMinor, taxMinor: taxRes.taxMinor,
          totalMinor: taxRes.totalMinor, currency: catalog.pro.currency, date: dueDate ?? "" };
      }

      const buyerCountry = details?.address_country ?? null;
      const displayPrices = displayPricesFor(buyerCountry);

      // What the account should be told right now. A subscription that ended after its retries ran out
      // has no live row, so it is read separately.
      let endedForPayment: { canceledAt: string } | null = null;
      // Trial history belongs to the address, and outlives its account. Only someone who has shown the
      // address is theirs is told; starting a trial asks the same.
      let trialAvailable: boolean | null = false;
      if (!sub) {
        const { rows: me } = await db.query<{ email: string; email_verified: boolean }>("select email, email_verified from users where id = $1", [caller.userId]);
        if (!me[0]?.email_verified) trialAvailable = null;
        else {
          const { rows: used } = await db.query("select 1 from trial_email_hashes where email_hash = $1", [emailHash(me[0].email)]);
          trialAvailable = !used.length && caller.plan === "free";
        }
        const { rows: ended } = await db.query<{ canceled_at: string }>(
          `select canceled_at from sim_subscriptions where user_id = $1 and canceled_at is not null and retry_count >= 3
           order by canceled_at desc limit 1`, [caller.userId]);
        if (ended[0]) endedForPayment = { canceledAt: new Date(ended[0].canceled_at).toISOString() };
      }
      const pmWalletId = pmWallet(pm);
      const notices = deriveNotices({
        status: sub ? (sub.status as BillingAccount["status"]) : "none",
        interval: sub ? (sub.interval as "month" | "year") : null,
        trialEndsAt: isoOrNull(sub?.trial_ends_at),
        currentPeriodEnd: isoOrNull(sub?.current_period_end),
        cancelAtPeriodEnd: sub?.cancel_at_period_end ?? false,
        method: pm ? { label: describePaymentMethod({ brand: pm.brand, last4: pm.last4, wallet: pmWalletId }), expMonth: pm.exp_month, expYear: pm.exp_year } : null,
        retryCount: sub?.retry_count ?? 0,
        nextRetryAt: isoOrNull(sub?.next_retry_at),
        endedForPayment,
        earlyCardBonusAvailable: hasEarlyBonusAvailable,
        earlyCardBonusDays: catalog.trial.earlyCardBonusDays,
      }, new Date(), scheduleFor(settings.notices, buyerCountry));

      const account: BillingAccount = {
        mode: "simulated",
        plan: caller.plan,
        status: sub ? (sub.status as BillingAccount["status"]) : "none",
        interval: sub ? (sub.interval as "month" | "year") : null,
        trialEndsAt: sub?.trial_ends_at ?? null,
        currentPeriodEnd: sub?.current_period_end ?? null,
        cancelAtPeriodEnd: sub?.cancel_at_period_end ?? false,
        paymentMethod: pmSummary(pm),
        billingDetails: detailsToPublic(details),
        upcomingInvoice: upcoming,
        earlyCardBonusAvailable: hasEarlyBonusAvailable,
        earlyCardBonusDays: catalog.trial.earlyCardBonusDays,
        trialAvailable,
        trialDays: catalog.pro.trialDays,
        trialDaysWithMethod: catalog.pro.trialDays + catalog.trial.earlyCardBonusDays,
        wallets: SIMULATED_WALLETS,
        prices: { monthly: catalog.pro.monthlyCents, yearly: catalog.pro.yearlyCents, currency: catalog.pro.currency },
        display: displayPrices,
        requiresWithdrawalWaiver: requiresWaiver(details?.address_country, details?.is_company),
        withdrawal: withdrawalInfo(sub, details),
        notices,
      };
      return account;
    });

    // ---- POST /v1/billing/trial ----
    // One step: starts the trial and, when `method` names a test method, attaches it in the
    // same transaction with the early-card bonus granted at once. Without `method` it is the
    // card-free trial.
    // Stripe mapping: create the Subscription with trial_period_days (base days, plus the bonus
    //   when a method is given), payment_method_collection=if_required,
    //   trial_settings.end_behavior.missing_payment_method=cancel. With a method, first confirm a
    //   SetupIntent (Express Checkout Element for wallets) and pass its payment method as
    //   default_payment_method; a failed SetupIntent means no subscription is created.
    app.post("/v1/billing/trial", async (req, reply) => {
      const caller = await gate(req, reply);
      if (!caller) return reply;
      const body = (req.body ?? {}) as {
        interval?: unknown; code?: unknown; method?: unknown;
        ageConfirmed?: unknown; withdrawalWaiver?: unknown; termsVersion?: unknown;
        // buyerCountry: the billing country the buyer declared at checkout (ISO 3166-1 alpha-2).
        // Required whenever no country is already on file for the account.
        // Must be a valid ISO 3166-1 alpha-2 code; anything else is a 400 error.
        buyerCountry?: unknown;
      };
      const interval: Interval = body.interval === "year" ? "year" : "month";

      // Validate buyerCountry: must be a real ISO 3166-1 alpha-2 code or absent.
      // Accepts lowercase and leading/trailing whitespace; rejects full country names,
      // single-letter codes, and codes not in the maintained ISO 3166-1 set.
      let buyerCountry: string | null = null;
      if (body.buyerCountry !== undefined && body.buyerCountry !== null) {
        if (typeof body.buyerCountry !== "string") {
          return reply.code(400).send({ error: "bad-country-code", detail: "buyerCountry must be a string ISO 3166-1 alpha-2 code." });
        }
        const upper = body.buyerCountry.trim().toUpperCase();
        if (!/^[A-Z]{2}$/.test(upper) || !VALID_COUNTRY_CODES.has(upper)) {
          return reply.code(400).send({ error: "bad-country-code", detail: "buyerCountry must be a valid ISO 3166-1 alpha-2 code." });
        }
        buyerCountry = upper;
      }

      let methodId: TestMethodId | null = null;
      if (body.method !== undefined && body.method !== null) {
        if (typeof body.method !== "string" || !Object.hasOwn(TEST_METHODS, body.method)) {
          return reply.code(400).send({ error: "bad-test-method",
            validMethods: Object.keys(TEST_METHODS),
            note: "Simulated mode only accepts named test methods. Real card numbers are never accepted in test mode." });
        }
        methodId = body.method as TestMethodId;
      }

      if (caller.plan !== "free") return reply.code(409).send({ error: "already-subscribed", plan: caller.plan });
      const existing = await getSubscription(db, caller.userId);
      if (existing) return reply.code(409).send({ error: "already-subscribed", plan: caller.plan });

      // Age confirmation (18+): required for all paid services.
      if (body.ageConfirmed !== true) {
        return reply.code(422).send({ error: "age-confirmation-required", detail: "Pass ageConfirmed: true to confirm you are 18 or older." });
      }

      // One trial per verified email address.
      const { rows: userRow } = await db.query<{ email: string; email_verified: boolean }>(
        "select email, email_verified from users where id = $1", [caller.userId]);
      const user = userRow[0];
      if (!user?.email_verified) return reply.code(403).send({ error: "email-not-verified" });

      // Three signals about where the buyer lives: the method's card country (a code-time fixture
      // here, card.country in Stripe; no request field can set it), the country the buyer declared,
      // and a country already on file. Where a card was issued is not where a consumer lives, so
      // no signal outranks another for the consumer rules: the waiver applies when ANY of them is
      // in the EU/EEA/UK and the buyer is not a company. The checks run before the email-hash
      // insert, so a 422 never uses up the one trial per verified email.
      const methodCountry: string | null = methodId ? (TEST_METHODS[methodId].country ?? null) : null;
      const details = await getDetails(db, caller.userId);
      const onFile = details?.address_country?.toUpperCase() ?? null;
      const signals = [buyerCountry, methodCountry, onFile].filter((c): c is string => c !== null);

      // Without any country the rules that apply are unknown. Refuse rather than skip them.
      if (signals.length === 0) {
        return reply.code(422).send({
          error: "billing-country-required",
          detail: "Provide buyerCountry (ISO 3166-1 alpha-2) so we can apply the correct consumer-protection rules.",
        });
      }

      // Withdrawal waiver: required for EU/EEA/GB non-business buyers.
      // 422 Unprocessable Entity: the request was well-formed but the waiver consent is missing.
      if (signals.some((c) => requiresWaiver(c, details?.is_company)) && body.withdrawalWaiver !== true) {
        return reply.code(422).send({
          error: "withdrawal-waiver-required",
          detail: "EU/EEA/GB law requires you to confirm you want the service to start immediately and understand you lose your 14-day right of withdrawal.",
        });
      }

      const hash = emailHash(user.email);
      const { rows: trialUsed } = await db.query("select 1 from trial_email_hashes where email_hash = $1", [hash]);
      if (trialUsed.length) return reply.code(409).send({ error: "trial-already-used" });

      // A declining method is a failed setup: nothing is created and the one trial is not used up.
      if (methodId && TEST_METHODS[methodId].declines) {
        return reply.code(402).send({ error: "payment-method-declined", method: methodId });
      }

      // Offer code: validate with normalizeCode from offers.ts (the same pattern the Stripe path
      // uses via lookupOffer). An unknown or malformed code does not block the trial.
      let offerCode: string | null = null;
      let codeStatus: "applied" | "unknown" | null = null;
      let offerTrialDays = 0;
      if (body.code !== undefined && body.code !== null) {
        const rawCode = normalizeCode(body.code);
        const validFmt = rawCode !== null;
        if (validFmt) {
          const offer = catalog.offers?.[rawCode];
          if (offer) {
            offerCode = rawCode;
            codeStatus = "applied";
            offerTrialDays = typeof offer.trialDays === "number" && offer.trialDays > 0 ? offer.trialDays : 0;
          } else {
            codeStatus = "unknown";
          }
        } else {
          codeStatus = "unknown";
        }
      }

      const now = new Date();
      const bonusDays = methodId ? catalog.trial.earlyCardBonusDays : 0;
      const baseDays = catalog.pro.trialDays + bonusDays;
      const trialDays = Math.max(baseDays, offerTrialDays);
      const trialEndsAt = addDays(now, trialDays);
      const id = uid();
      const termsVersion = typeof body.termsVersion === "string" ? body.termsVersion : null;
      const waiverAt = body.withdrawalWaiver === true ? now.toISOString() : null;

      await db.transaction(async (tx) => {
        await tx.query("insert into trial_email_hashes (email_hash) values ($1) on conflict do nothing", [hash]);
        await tx.query(
          `insert into sim_subscriptions (id, user_id, plan, status, interval, trial_ends_at,
             current_period_start, current_period_end, age_confirmed_at, withdrawal_waiver_at, withdrawal_waiver_terms,
             last_contract_change_at, early_card_bonus_granted, offer_code)
           values ($1,$2,'pro','trialing',$3,$4,$5,$6,$7,$8,$9,$5,$10,$11)`,
          [id, caller.userId, interval, trialEndsAt.toISOString(), now.toISOString(), trialEndsAt.toISOString(),
           now.toISOString(), waiverAt, termsVersion, bonusDays > 0, offerCode],
        );
        await tx.query("update users set plan = 'pro', updated_at = now() where id = $1", [caller.userId]);
        if (methodId) await savePaymentMethod(tx, caller.userId, methodId);
        // One country is stored, for tax, display prices and the withdrawal right. An EU/EEA/UK
        // signal wins so the consumer rules keep applying after the trial starts: the country on
        // file first (kept), then the declared one, then the method's. With none in the region,
        // the one on file is kept, else the declared one, else the method's.
        const inRegion = [onFile, buyerCountry, methodCountry].find((c) => c !== null && EEA_AND_UK.has(c));
        const stored = inRegion ?? onFile ?? buyerCountry ?? methodCountry;
        if (stored && stored !== onFile) {
          await tx.query(
            `insert into sim_billing_details (user_id, address_country)
             values ($1, $2)
             on conflict (user_id) do update set address_country = excluded.address_country, updated_at = now()`,
            [caller.userId, stored],
          );
        }
      });

      const tm = methodId ? TEST_METHODS[methodId] : null;
      const methodData: Record<string, string | null> = tm ? { brand: tm.brand, last4: tm.last4, wallet: tm.wallet } : {};
      await sink({ kind: "trial_started", userId: caller.userId, email: user.email,
        key: id, data: { trialEndsAt: trialEndsAt.toISOString(), interval, hasPaymentMethod: !!tm, ...methodData,
          // Offered only to a trial that starts with no method.
          bonusDays: tm ? 0 : catalog.trial.earlyCardBonusDays } }).catch(() => {});
      if (tm) {
        await sink({ kind: "payment_method_added", userId: caller.userId, email: user.email,
          key: id, data: { ...methodData, bonusDays, bonusDaysGranted: bonusDays } }).catch(() => {});
      }

      return reply.code(201).send({
        trialEndsAt: trialEndsAt.toISOString(), interval, trialDays, bonusDaysGranted: bonusDays,
        paymentMethod: tm ? { brand: tm.brand, last4: tm.last4, expMonth: tm.expMonth, expYear: tm.expYear, wallet: tm.wallet } : null,
        ...(codeStatus !== null ? { codeStatus } : {}),
      });
    });

    // ---- POST /v1/billing/payment-method ----
    // Accepts only named test methods. Stripe mapping: SetupIntent -> PaymentMethod.attach.
    app.post("/v1/billing/payment-method", async (req, reply) => {
      const caller = await gate(req, reply);
      if (!caller) return reply;
      const body = (req.body ?? {}) as { test?: unknown };
      const testId = typeof body.test === "string" ? body.test as TestMethodId : null;
      if (!testId || !Object.hasOwn(TEST_METHODS, testId)) {
        return reply.code(400).send({ error: "bad-test-method",
          validMethods: Object.keys(TEST_METHODS),
          note: "Simulated mode only accepts named test methods. Real card numbers are never accepted in test mode." });
      }

      const tm = TEST_METHODS[testId];
      const existing = await getPaymentMethod(db, caller.userId);
      const id = await savePaymentMethod(db, caller.userId, testId);

      let bonusDaysGranted = 0;
      const sub = await getSubscription(db, caller.userId);
      const bonusDays = catalog.trial.earlyCardBonusDays;
      if (sub && sub.status === "trialing" && !sub.early_card_bonus_granted && !existing && bonusDays > 0) {
        const newTrialEnd = addDays(new Date(sub.trial_ends_at ?? new Date()), bonusDays);
        await db.query(
          `update sim_subscriptions set trial_ends_at = $1, early_card_bonus_granted = true, updated_at = now()
           where id = $2`,
          [newTrialEnd.toISOString(), sub.id],
        );
        bonusDaysGranted = bonusDays;
      }

      const { rows: userRow } = await db.query<{ email: string }>("select email from users where id = $1", [caller.userId]);
      await sink({ kind: "payment_method_added", userId: caller.userId, email: userRow[0]?.email ?? "",
        key: id, data: { brand: tm.brand, last4: tm.last4, wallet: tm.wallet, bonusDays: bonusDaysGranted, bonusDaysGranted } }).catch(() => {});

      return { brand: tm.brand, last4: tm.last4, expMonth: tm.expMonth, expYear: tm.expYear, wallet: tm.wallet, bonusDaysGranted };
    });

    // ---- DELETE /v1/billing/payment-method ----
    app.delete("/v1/billing/payment-method", async (req, reply) => {
      const caller = await gate(req, reply);
      if (!caller) return reply;
      await db.query("delete from sim_payment_methods where user_id = $1", [caller.userId]);
      return reply.code(204).send();
    });

    // ---- PUT /v1/billing/details ----
    app.put("/v1/billing/details", async (req, reply) => {
      const caller = await gate(req, reply);
      if (!caller) return reply;
      const b = (req.body ?? {}) as Partial<{
        invoiceName: string; invoiceEmail: string; isCompany: boolean;
        companyName: string; taxIdType: string; taxIdValue: string;
        addressLine1: string; addressLine2: string; addressCity: string;
        addressRegion: string; addressPostal: string; addressCountry: string;
      }>;

      // Validate country code if provided.
      if (b.addressCountry && !/^[A-Z]{2}$/.test(b.addressCountry.toUpperCase())) {
        return reply.code(400).send({ error: "bad-country", detail: "Country must be an ISO 3166-1 alpha-2 code" });
      }

      // Validate tax ID format if provided.
      if (b.taxIdType && b.taxIdValue) {
        if (!validateTaxIdFormat(b.taxIdType, b.taxIdValue)) {
          return reply.code(400).send({ error: "bad-tax-id", detail: `Format check failed for type ${b.taxIdType}` });
        }
      }

      // Determine VIES verification state.
      // Only eu_vat IDs are checked against VIES. uk_vat is format-only (HMRC API requires registration).
      // A change to taxIdValue triggers a fresh VIES check; a change to other fields does not.
      const existing = await getDetails(db, caller.userId);
      const taxIdChanged = b.taxIdType !== existing?.tax_id_type || b.taxIdValue !== existing?.tax_id_value;
      let newViesStatus: string | null = existing?.tax_id_vies_status ?? null;
      let newVerifiedAt: string | null = existing?.tax_id_verified_at ?? null;
      let newVerificationRef: string | null = existing?.tax_id_verification_ref ?? null;

      if (taxIdChanged) {
        if (b.taxIdType === "eu_vat" && b.taxIdValue) {
          // Run VIES check; never log the VAT number itself.
          const result = await checkVies(b.taxIdType, b.taxIdValue);
          newViesStatus = result.status;
          newVerifiedAt = new Date().toISOString();
          newVerificationRef = result.consultationNumber;
        } else {
          // Other types: reset VIES fields (not applicable or not checked).
          newViesStatus = null;
          newVerifiedAt = null;
          newVerificationRef = null;
        }
      }

      const str = (v: unknown) => typeof v === "string" ? v.trim().slice(0, 200) || null : null;
      await db.query(
        `insert into sim_billing_details (user_id, invoice_name, invoice_email, is_company, company_name,
           tax_id_type, tax_id_value, tax_id_vies_status, tax_id_verified_at, tax_id_verification_ref,
           address_line1, address_line2, address_city, address_region, address_postal, address_country)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         on conflict (user_id) do update set
           invoice_name=$2, invoice_email=$3, is_company=$4, company_name=$5,
           tax_id_type=$6, tax_id_value=$7, tax_id_vies_status=$8, tax_id_verified_at=$9, tax_id_verification_ref=$10,
           address_line1=$11, address_line2=$12, address_city=$13, address_region=$14,
           address_postal=$15, address_country=$16, updated_at=now()`,
        [
          caller.userId, str(b.invoiceName), str(b.invoiceEmail),
          typeof b.isCompany === "boolean" ? b.isCompany : false,
          str(b.companyName), str(b.taxIdType), str(b.taxIdValue),
          newViesStatus, newVerifiedAt, newVerificationRef,
          str(b.addressLine1), str(b.addressLine2), str(b.addressCity),
          str(b.addressRegion), str(b.addressPostal),
          b.addressCountry ? b.addressCountry.toUpperCase().slice(0, 2) : null,
        ],
      );
      return { ok: true, taxIdViesStatus: newViesStatus ?? null };
    });

    // ---- POST /v1/billing/change/preview ----
    app.post("/v1/billing/change/preview", async (req, reply) => {
      const caller = await gate(req, reply);
      if (!caller) return reply;
      const body = (req.body ?? {}) as { interval?: unknown };
      const toInterval: Interval = body.interval === "year" ? "year" : "month";
      const sub = await getSubscription(db, caller.userId);
      if (!sub || sub.status === "canceled") return reply.code(409).send({ error: "no-active-subscription" });

      const { monthlyCents, yearlyCents, currency } = catalog.pro;
      const fromInterval = sub.interval as Interval;
      const preview = buildChangePreview("pro", "pro", fromInterval, toInterval, sub, monthlyCents, yearlyCents, currency);
      if (!preview.immediateChargeMinor) return preview;
      const tax = taxFor(await getDetails(db, caller.userId), settings, preview.immediateChargeMinor);
      return { ...preview, immediateChargeMinor: tax.totalMinor, taxMinor: tax.taxMinor };
    });

    // ---- POST /v1/billing/change ----
    app.post("/v1/billing/change", async (req, reply) => {
      const caller = await gate(req, reply);
      if (!caller) return reply;
      const body = (req.body ?? {}) as { interval?: unknown; withdrawalWaiver?: unknown; termsVersion?: unknown; expectedChargeMinor?: unknown };
      const toInterval: Interval = body.interval === "year" ? "year" : "month";
      const sub = await getSubscription(db, caller.userId);
      if (!sub || sub.status === "canceled") return reply.code(409).send({ error: "no-active-subscription" });

      // Withdrawal waiver check for EU/EEA/GB non-business plan upgrades.
      const changeDetails = await getDetails(db, caller.userId);
      if (requiresWaiver(changeDetails?.address_country, changeDetails?.is_company) && body.withdrawalWaiver !== true) {
        return reply.code(422).send({
          error: "withdrawal-waiver-required",
          detail: "EU/EEA/GB law requires you to confirm you want the service to start immediately and understand you lose your 14-day right of withdrawal.",
        });
      }

      const { monthlyCents, yearlyCents, currency } = catalog.pro;
      const fromInterval = sub.interval as Interval;
      if (fromInterval === toInterval) return reply.code(409).send({ error: "already-on-this-interval" });

      const now = new Date();
      if (fromInterval === "month" && toInterval === "year") {
        // Upgrade: immediate, with proration credit for unused days.
        const daysLeft = Math.max(0, Math.round((new Date(sub.current_period_end).getTime() - now.getTime()) / 86400000));
        const totalDays = Math.round((new Date(sub.current_period_end).getTime() - new Date(sub.current_period_start).getTime()) / 86400000);
        const credit = totalDays > 0 ? Math.round(monthlyCents * daysLeft / totalDays) : 0;
        const charged = Math.max(0, yearlyCents - credit);
        // The buyer approved the total they were shown. Another session's new billing details, or a day gone by,
        // can change it: then nothing happens until they have seen the new one. Older clients don't send it.
        if (body.expectedChargeMinor !== undefined && body.expectedChargeMinor !== taxFor(changeDetails, settings, charged).totalMinor) {
          return reply.code(409).send({ error: "quote-changed" });
        }
        const newPeriodEnd = addYears(now, 1);
        // Set last_contract_change_at so the 14-day withdrawal window is refreshed for the new yearly contract.
        await db.query(
          `update sim_subscriptions set interval = 'year', current_period_start = $1, current_period_end = $2,
           last_contract_change_at = $1, updated_at = $1 where id = $3`,
          [now.toISOString(), newPeriodEnd.toISOString(), sub.id],
        );
        const pm = await getPaymentMethod(db, caller.userId);
        const { rows: userRow } = await db.query<{ email: string }>("select email from users where id = $1", [caller.userId]);
        if (pm && TEST_METHODS[pm.test_method as TestMethodId]?.declines === false) {
          const updatedSub = { ...sub, interval: "year", current_period_start: now.toISOString(), current_period_end: newPeriodEnd.toISOString() };
          const lines = credit > 0 ? [{ kind: "proration", description: "Credit for unused monthly time", amount_minor: -credit }] : [];
          await createAndPayInvoice(db, caller.userId, userRow[0]?.email ?? caller.email, updatedSub, charged, currency, pm, settings, lines, now, changeDetails);
        }
        await sink({ kind: "plan_changed", userId: caller.userId, email: userRow[0]?.email ?? caller.email,
          key: `${sub.id}:year:${Date.now()}`, data: { fromPlan: "pro", toPlan: "pro", fromInterval: "month", toInterval: "year", effectiveAt: now.toISOString() } }).catch(() => {});
        return { effectiveAt: now.toISOString(), toInterval: "year" };
      } else {
        // Downgrade: at period end.
        await db.query("update sim_subscriptions set interval = 'month', updated_at = now() where id = $1", [sub.id]);
        const { rows: userRow } = await db.query<{ email: string }>("select email from users where id = $1", [caller.userId]);
        await sink({ kind: "plan_changed", userId: caller.userId, email: userRow[0]?.email ?? caller.email,
          key: `${sub.id}:month:${Date.now()}`, data: { fromPlan: "pro", toPlan: "pro", fromInterval: "year", toInterval: "month", effectiveAt: sub.current_period_end } }).catch(() => {});
        return { effectiveAt: sub.current_period_end, toInterval: "month" };
      }
    });

    // ---- POST /v1/billing/cancel ----
    app.post("/v1/billing/cancel", async (req, reply) => {
      const caller = await gate(req, reply);
      if (!caller) return reply;
      const body = (req.body ?? {}) as { reason?: unknown };
      const validReasons = ["not-using-it", "too-expensive", "switching-to-another", "pausing", "other"];
      const reason = typeof body.reason === "string" && validReasons.includes(body.reason) ? body.reason : null;
      const sub = await getSubscription(db, caller.userId);
      if (!sub || sub.cancel_at_period_end) return reply.code(409).send({ error: "already-canceling" });

      await db.query(
        "update sim_subscriptions set cancel_at_period_end = true, updated_at = now() where id = $1",
        [sub.id],
      );
      const { rows: userRow } = await db.query<{ email: string }>("select email from users where id = $1", [caller.userId]);
      await sink({ kind: "subscription_canceled", userId: caller.userId, email: userRow[0]?.email ?? caller.email,
        key: `${sub.id}:${Date.now()}`, data: { endsAt: sub.current_period_end, reason } }).catch(() => {});
      return { cancelAtPeriodEnd: true, endsAt: sub.current_period_end };
    });

    // ---- POST /v1/billing/resume ----
    app.post("/v1/billing/resume", async (req, reply) => {
      const caller = await gate(req, reply);
      if (!caller) return reply;
      const sub = await getSubscription(db, caller.userId);
      if (!sub || !sub.cancel_at_period_end) return reply.code(409).send({ error: "not-canceling" });
      await db.query("update sim_subscriptions set cancel_at_period_end = false, updated_at = now() where id = $1", [sub.id]);
      const { rows: userRow } = await db.query<{ email: string }>("select email from users where id = $1", [caller.userId]);
      await sink({ kind: "subscription_resumed", userId: caller.userId, email: userRow[0]?.email ?? caller.email,
        key: `${sub.id}:${Date.now()}`, data: {} }).catch(() => {});
      return { cancelAtPeriodEnd: false };
    });

    // ---- POST /v1/billing/withdraw ----
    // Statutory 14-day right of withdrawal (Directive (EU) 2023/2673).
    // Only available to EU/EEA/GB non-company buyers within 14 days of their contract start.
    //
    // Refund rule (documented here for lawyer review):
    //   - If the consumer did NOT request immediate start (withdrawal_waiver_at IS NULL):
    //     full refund of any amounts charged.
    //   - If the consumer DID request immediate start (waiver given) and the subscription
    //     is still trialing (no payment taken): no refund (service was free).
    //   - If the consumer gave the waiver and the subscription converted to active (payment taken):
    //     pro-rata refund for the unused portion of the paid period.
    //     Formula: round(paid_total * remaining_days / total_period_days).
    //
    // LAWYER: Review this rule against CRD Art. 14(3) and UK CCRs 2013 Reg. 36.
    // The pro-rata rule is the statutory minimum; a more generous policy is at Nekko Labs' discretion.
    app.post("/v1/billing/withdraw", async (req, reply) => {
      const caller = await gate(req, reply);
      if (!caller) return reply;

      const sub = await getSubscription(db, caller.userId);
      if (!sub) return reply.code(409).send({ error: "no-active-subscription" });

      // Check region eligibility.
      const details = await getDetails(db, caller.userId);
      if (!requiresWaiver(details?.address_country, details?.is_company)) {
        return reply.code(409).send({ error: "not-eligible", detail: "Withdrawal right only applies to EU/EEA/GB non-business buyers." });
      }

      // Check if already withdrawn.
      if (sub.withdrawal_at) {
        return reply.code(409).send({ error: "already-withdrawn", withdrawnAt: sub.withdrawal_at });
      }

      // Check 14-day window.
      const info = withdrawalInfo(sub, details);
      if (!info?.eligible) {
        return reply.code(409).send({ error: "withdrawal-window-closed", detail: "The 14-day withdrawal period has ended." });
      }

      const now = new Date();

      // Compute refund amount.
      let refundMinor = 0;
      const currency = catalog.pro.currency;
      if (sub.status === "active") {
        if (sub.withdrawal_waiver_at) {
          // Waiver given + subscription active = payment was made. Pro-rata refund.
          const periodStart = new Date(sub.current_period_start);
          const periodEnd = new Date(sub.current_period_end);
          const totalDays = Math.max(1, Math.round((periodEnd.getTime() - periodStart.getTime()) / 86400000));
          const daysElapsed = Math.max(0, Math.round((now.getTime() - periodStart.getTime()) / 86400000));
          const daysRemaining = Math.max(0, totalDays - daysElapsed);
          const chargedAmount = sub.interval === "year" ? catalog.pro.yearlyCents : catalog.pro.monthlyCents;
          refundMinor = Math.round(chargedAmount * daysRemaining / totalDays);
        } else {
          // No waiver = service was not supposed to start → full refund.
          refundMinor = sub.interval === "year" ? catalog.pro.yearlyCents : catalog.pro.monthlyCents;
        }
      }
      // If trialing: no money charged regardless of waiver → refundMinor stays 0.

      // Record withdrawal and cancel subscription.
      await db.query(
        `update sim_subscriptions
         set withdrawal_at = $1, withdrawal_refund_minor = $2,
             status = 'canceled', canceled_at = $1, cancel_at_period_end = false, updated_at = $1
         where id = $3`,
        [now.toISOString(), refundMinor, sub.id],
      );
      await db.query("update users set plan = 'free', updated_at = $1 where id = $2", [now.toISOString(), caller.userId]);

      // Fire lifecycle event and send confirmation email.
      const { rows: userRow } = await db.query<{ email: string }>("select email from users where id = $1", [caller.userId]);
      const email = userRow[0]?.email ?? caller.email;
      await sink({
        kind: "contract_withdrawn",
        userId: caller.userId,
        email,
        key: sub.id,
        data: { withdrawnAt: now.toISOString(), refundMinor, currency },
      }).catch(() => {});

      return { withdrawnAt: now.toISOString(), refundMinor, currency };
    });

    // ---- GET /v1/billing/invoices ----
    app.get("/v1/billing/invoices", async (req, reply) => {
      const caller = await gate(req, reply);
      if (!caller) return reply;
      const { rows } = await db.query<InvoiceRow>(
        "select * from sim_invoices where user_id = $1 order by created_at desc limit 100",
        [caller.userId],
      );
      const list: InvoiceSummary[] = rows.map((r) => ({
        id: r.id, number: r.number, status: r.status,
        totalMinor: r.total_minor, currency: r.currency,
        paidAt: r.paid_at ?? null, createdAt: r.created_at,
      }));
      return { invoices: list };
    });

    // ---- GET /v1/billing/invoices/:id ----
    app.get("/v1/billing/invoices/:id", async (req, reply) => {
      const caller = await gate(req, reply);
      if (!caller) return reply;
      const id = (req.params as { id: string }).id;
      const { rows } = await db.query<InvoiceRow>(
        "select * from sim_invoices where id = $1 and user_id = $2",
        [id, caller.userId],
      );
      const inv = rows[0];
      if (!inv) return reply.code(404).send({ error: "not-found" });

      const { rows: lineRows } = await db.query<LineRow>(
        "select * from sim_invoice_lines where invoice_id = $1 order by sort_order",
        [id],
      );

      const pm: PaymentMethodSummary | null = inv.payment_method_last4
        ? { brand: inv.payment_method_brand ?? "", last4: inv.payment_method_last4, expMonth: 0, expYear: 0, wallet: null }
        : null;

      const detail: InvoiceDetail = {
        id: inv.id, number: inv.number, status: inv.status, currency: inv.currency,
        subtotalMinor: inv.subtotal_minor, taxMinor: inv.tax_minor, totalMinor: inv.total_minor,
        taxRate: inv.tax_rate ? Number(inv.tax_rate) : null,
        taxJurisdiction: inv.tax_jurisdiction, taxWording: inv.tax_wording,
        periodStart: inv.period_start, periodEnd: inv.period_end, paidAt: inv.paid_at,
        paymentMethod: pm,
        buyer: {
          invoiceName: inv.buyer_name, email: inv.buyer_email,
          isCompany: !!inv.buyer_company, companyName: inv.buyer_company,
          taxIdValue: inv.buyer_tax_id,
          addressCountry: (inv.buyer_address as Record<string, string> | null)?.country ?? null,
        },
        sellerName: inv.seller_name,
        lines: lineRows.map((l) => ({ id: l.id, kind: l.kind, description: l.description, amountMinor: l.amount_minor })),
        createdAt: inv.created_at,
      };
      return detail;
    });

    // ---- POST /v1/billing/invoices/:id/link -> short-lived signed URL ----
    // Also registered as GET because the desktop UI calls GET /v1/billing/invoices/:id/link.
    const handleInvoiceLink = async (req: Parameters<typeof gate>[0], reply: Parameters<typeof gate>[1]) => {
      const caller = await gate(req, reply);
      if (!caller) return reply;
      const id = (req.params as { id: string }).id;
      const { rows } = await db.query("select 1 from sim_invoices where id = $1 and user_id = $2", [id, caller.userId]);
      if (!rows.length) return reply.code(404).send({ error: "not-found" });

      const token = randomBytes(24).toString("base64url");
      await db.query(
        "insert into invoice_download_tokens (token, invoice_id) values ($1, $2)",
        [token, id],
      );
      // Expire old tokens for this invoice.
      await db.query("delete from invoice_download_tokens where invoice_id = $1 and token <> $2 and expires_at < now()", [id, token]);
      const url = `${publicUrl}/v1/billing/invoices/${encodeURIComponent(id)}/download?token=${token}`;
      return { url, expiresIn: 600 };
    };
    app.post("/v1/billing/invoices/:id/link", handleInvoiceLink);
    // GET alias: desktop UI calls GET instead of POST.
    app.get("/v1/billing/invoices/:id/link", handleInvoiceLink);

    // ---- GET /v1/billing/invoices/:id/download ---- (token in query, or Bearer auth)
    // The /link flow issues a short-lived token. The web UI may also call this route
    // directly with a Bearer token (bypassing /link); Bearer auth is accepted as a fallback.
    app.get("/v1/billing/invoices/:id/download", async (req, reply) => {
      reply.header("cache-control", "no-store");
      const { id } = req.params as { id: string };
      const q = req.query as Record<string, string>;
      const token = q.token;
      const format = q.format === "pdf" ? "pdf" : "html";

      // Accept either a short-lived signed token (via /link) or a valid Bearer session.
      let authorisedUserId: string | null = null;
      if (token) {
        const { rows } = await db.query<{ invoice_id: string; expires_at: string; user_id?: string }>(
          "select t.invoice_id, t.expires_at, i.user_id from invoice_download_tokens t join sim_invoices i on i.id = t.invoice_id where t.token = $1",
          [token],
        );
        const tok = rows[0];
        if (!tok || tok.invoice_id !== id || new Date(tok.expires_at) <= new Date()) {
          return reply.code(410).send({ error: "link-expired" });
        }
        authorisedUserId = tok.user_id ?? null;
      } else if (req.headers.authorization) {
        // Bearer auth fallback: web UI downloads directly without the /link step.
        const caller = await authenticate(db, req).catch(() => null);
        if (!caller) return reply.code(401).send({ error: "unauthorised" });
        authorisedUserId = caller.userId;
      } else {
        return reply.code(410).send({ error: "link-expired" });
      }

      const { rows: invRows } = await db.query<InvoiceRow>("select * from sim_invoices where id = $1 and user_id = $2", [id, authorisedUserId]);
      const inv = invRows[0];
      if (!inv) return reply.code(404).send({ error: "not-found" });

      const { rows: lineRows } = await db.query<LineRow>(
        "select * from sim_invoice_lines where invoice_id = $1 order by sort_order",
        [id],
      );

      const renderData = {
        number: inv.number ?? inv.id,
        status: inv.status, currency: inv.currency,
        subtotalMinor: inv.subtotal_minor, taxMinor: inv.tax_minor, totalMinor: inv.total_minor,
        taxRate: inv.tax_rate ? Number(inv.tax_rate) : null,
        taxJurisdiction: inv.tax_jurisdiction, taxWording: inv.tax_wording,
        periodStart: inv.period_start, periodEnd: inv.period_end, paidAt: inv.paid_at,
        paymentMethodBrand: inv.payment_method_brand, paymentMethodLast4: inv.payment_method_last4,
        lines: lineRows.map((l) => ({ description: l.description, amountMinor: l.amount_minor })),
        buyer: {
          name: inv.buyer_name, email: inv.buyer_email, company: inv.buyer_company,
          taxId: inv.buyer_tax_id,
          address: inv.buyer_address as Record<string, string> | null,
        },
        seller: {
          name: inv.seller_name, address: inv.seller_address as Record<string, string> | null,
          taxRegistrations: inv.seller_tax_registrations as Record<string, string> | null,
        },
        mode: "simulated" as const,
      };

      const filename = `invoice-${(inv.number ?? inv.id).replace(/[^A-Za-z0-9-]/g, "-")}`;
      if (format === "pdf") {
        const pdf = renderInvoicePdf(renderData);
        reply.type("application/pdf").header("content-disposition", `attachment; filename="${filename}.pdf"`);
        return reply.send(pdf);
      } else {
        const html = renderInvoiceHtml(renderData);
        reply.type("text/html; charset=utf-8").header("content-disposition", `attachment; filename="${filename}.html"`);
        return reply.send(html);
      }
    });

    // ---- GET /v1/billing/plans (simulated variant) ----
    app.get("/v1/billing/plans", async (req, reply) => {
      reply.header("cache-control", "no-store");
      const caller = req.headers.authorization ? await authenticate(db, req) : null;
      if (!(await visible(caller?.userId ?? null))) return reply.code(404).send({ error: "not-found" });
      return {
        plans: [
          { id: "pro", amount: catalog.pro.monthlyCents, currency: catalog.pro.currency, interval: "month" },
          { id: "pro", amount: catalog.pro.yearlyCents, currency: catalog.pro.currency, interval: "year" },
        ],
        trialDays: catalog.pro.trialDays,
        trialDaysWithMethod: catalog.pro.trialDays + catalog.trial.earlyCardBonusDays,
        wallets: SIMULATED_WALLETS,
        mode: "simulated",
        // Read-only preview for a buyer who has no country on file yet: `?country=DE` adds the
        // tax-inclusive prices a consumer there must see before the trial starts, and whether the
        // waiver is asked. A missing or unknown country adds nothing. Nothing is stored.
        ...previewFor((req.query as { country?: unknown } | undefined)?.country),
      };
    });

    // ---- GET /v1/offers/:code (simulated: reads from catalog) ----
    app.get("/v1/offers/:code", async (req, reply) => {
      reply.header("cache-control", "no-store");
      const caller = req.headers.authorization ? await authenticate(db, req) : null;
      if (!(await visible(caller?.userId ?? null))) return reply.code(404).send({ error: "not-found" });
      const code = String((req.params as { code?: string }).code ?? "").toLowerCase().trim();
      const offer = catalog.offers?.[code];
      if (!offer) return reply.code(404).send({ valid: false });
      return { valid: true, kind: "offer", title: offer.title, detail: offer.detail };
    });

    // ---- POST /v1/billing/checkout (simulated: tell the app to use in-app trial flow) ----
    // The UI should call POST /v1/billing/trial instead when mode=simulated.
    app.post("/v1/billing/checkout", async (req, reply) => {
      const caller = await gate(req, reply);
      if (!caller) return reply;
      return reply.code(200).send({
        mode: "simulated",
        trialRoute: "/v1/billing/trial",
        note: "In simulated mode, start the trial via POST /v1/billing/trial. No external checkout page.",
      });
    });

    // ---- POST /v1/billing/portal (simulated: not available) ----
    // The Stripe provider redirects to a Stripe Customer Portal session. In simulated
    // mode there is no external portal, so the app falls back to its built-in account
    // management UI. Return 409 so the client knows to skip the redirect.
    app.post("/v1/billing/portal", async (req, reply) => {
      const caller = await gate(req, reply);
      if (!caller) return reply;
      return reply.code(409).send({ error: "not-available-in-simulated-mode" });
    });
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildChangePreview(
  fromPlan: Plan, toPlan: Plan, fromInterval: Interval, toInterval: Interval,
  sub: SubRow, monthlyCents: number, yearlyCents: number, currency: string,
): ChangePreview {
  const now = new Date();
  if (fromInterval === "month" && toInterval === "year") {
    const daysLeft = Math.max(0, Math.round((new Date(sub.current_period_end).getTime() - now.getTime()) / 86400000));
    const totalDays = Math.round((new Date(sub.current_period_end).getTime() - new Date(sub.current_period_start).getTime()) / 86400000);
    const credit = totalDays > 0 ? Math.round(monthlyCents * daysLeft / totalDays) : 0;
    return {
      fromPlan, toPlan, fromInterval, toInterval,
      proratedCreditMinor: credit,
      immediateChargeMinor: Math.max(0, yearlyCents - credit),
      taxMinor: 0,
      effectiveAt: null, currency,
      note: "Switch to yearly now; unused monthly days become a credit.",
    };
  } else {
    return {
      fromPlan, toPlan, fromInterval, toInterval,
      proratedCreditMinor: 0, immediateChargeMinor: 0, taxMinor: 0,
      effectiveAt: sub.current_period_end, currency,
      note: "Switch to monthly when your current yearly period ends.",
    };
  }
}
