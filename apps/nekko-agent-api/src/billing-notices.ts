/**
 * Billing notices: what the account should be told right now.
 *
 * One place derives them from the subscription state, so the website, the
 * desktop app, the Local Web UI and the phones all word them the same. Nothing
 * here is stored: the same state and the same clock always give the same
 * notices. The text carries no amount; a client that has display prices shows
 * them beside the notice itself.
 *
 * The email is the durable legal notice. A notice is an extra and is never the
 * only place a legally required sentence appears.
 *
 * Stripe mapping: the inputs are the Subscription (status, trial_end,
 * current_period_end, cancel_at_period_end, latest_invoice attempt count and
 * next_payment_attempt) and the default payment method's card expiry.
 */

export type NoticeSeverity = "info" | "warning" | "urgent";

/** What fits the notice. Clients map each to their own control. */
export type NoticeAction =
  | "add-payment-method"
  | "update-payment-method"
  | "resume"
  | "view-plan";

export type NoticeKind =
  | "trial-ending"
  | "payment-failed"
  | "payment-retries-ended"
  | "method-expiring"
  | "cancels-on"
  | "renewal-coming";

export interface BillingNotice {
  /** Stable for the same situation (kind plus the date it is about), so a client can remember it was shown. */
  id: string;
  kind: NoticeKind;
  severity: NoticeSeverity;
  /** The words, in English, with the date written out. No amount. */
  text: string;
  /** The date the notice is about (ISO), or null. */
  date: string | null;
  action: NoticeAction;
  /** False for a notice the person must not be able to hide ("retries ran out"). */
  dismissible: boolean;
  /** For phones outside the United States storefront: no call to buy, no price. */
  neutralText: string;
}

/** The store-safe sentence a phone shows for anything that needs attention. */
export const NEUTRAL_NOTICE_TEXT = "Your account needs attention. Manage your account at nekkoagent.com.";

/**
 * How many days ahead each reminder shows, per region. Configuration, never
 * hard-coded dates: a region (a billing country code such as GB) can be given
 * its own schedule, so a rule that starts later in one country is switched on
 * by settings and no release.
 */
export interface NoticeSchedule {
  /** The trial-ending email goes out this many days before the end. */
  trialEndingEmailDays: number;
  /** A trial with a method shows its notice from this many days before the end. */
  trialEndingNoticeDays: number;
  /** A yearly renewal reminder (email and notice) goes out this many days before. */
  renewalReminderDays: number;
  /** A card that expires within this many days of now, or before the next charge, is flagged. */
  methodExpiringDays: number;
}

export const DEFAULT_NOTICE_SCHEDULE: NoticeSchedule = {
  trialEndingEmailDays: 3,
  trialEndingNoticeDays: 7,
  renewalReminderDays: 30,
  methodExpiringDays: 30,
};

export interface NoticeConfig {
  default: NoticeSchedule;
  /** Partial overrides by billing country code, upper case. */
  byCountry: Record<string, Partial<NoticeSchedule>>;
}

export const DEFAULT_NOTICE_CONFIG: NoticeConfig = { default: DEFAULT_NOTICE_SCHEDULE, byCountry: {} };

/** Reads NEKKO_BILLING_NOTICE_SCHEDULE (JSON). A bad value falls back to the defaults. */
export function noticeConfigFromEnv(raw: string | undefined): NoticeConfig {
  if (!raw) return DEFAULT_NOTICE_CONFIG;
  try {
    const parsed = JSON.parse(raw) as { default?: Partial<NoticeSchedule>; byCountry?: Record<string, Partial<NoticeSchedule>> };
    const clean = (o: Partial<NoticeSchedule> | undefined): Partial<NoticeSchedule> => {
      const out: Partial<NoticeSchedule> = {};
      for (const k of Object.keys(DEFAULT_NOTICE_SCHEDULE) as (keyof NoticeSchedule)[]) {
        const v = o?.[k];
        if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 365) out[k] = Math.floor(v);
      }
      return out;
    };
    const byCountry: Record<string, Partial<NoticeSchedule>> = {};
    for (const [cc, o] of Object.entries(parsed.byCountry ?? {})) byCountry[cc.toUpperCase()] = clean(o);
    return { default: { ...DEFAULT_NOTICE_SCHEDULE, ...clean(parsed.default) }, byCountry };
  } catch {
    return DEFAULT_NOTICE_CONFIG;
  }
}

/** The schedule for a billing country (or the default when none or no override). */
export function scheduleFor(config: NoticeConfig, country: string | null | undefined): NoticeSchedule {
  const over = country ? config.byCountry[country.toUpperCase()] : undefined;
  return over ? { ...config.default, ...over } : config.default;
}

export interface NoticeInput {
  status: "none" | "trialing" | "active" | "past_due" | "canceled";
  interval: "month" | "year" | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** The method on file, as the provider describes it in a sentence ("Apple Pay (Visa ending in 1881)"). Null when none. */
  method: { label: string; expMonth: number; expYear: number } | null;
  retryCount: number;
  nextRetryAt: string | null;
  /** The subscription that ended after its retries ran out, when there is no live one. */
  endedForPayment: { canceledAt: string } | null;
  earlyCardBonusAvailable: boolean;
  earlyCardBonusDays: number;
}

const DAY = 86_400_000;

function dateText(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}
const day = (iso: string) => iso.slice(0, 10);

/** Whole days from now until the date, rounded up, never negative. */
export function daysUntil(iso: string, now: Date): number {
  return Math.max(0, Math.ceil((new Date(iso).getTime() - now.getTime()) / DAY));
}

/** The last instant of a card's expiry month. */
function cardExpiry(expMonth: number, expYear: number): Date {
  return new Date(Date.UTC(expYear, expMonth, 1) - 1);
}

const order: Record<NoticeSeverity, number> = { urgent: 0, warning: 1, info: 2 };

/** Derives the notices for one account at `now`. Most urgent first. */
export function deriveNotices(input: NoticeInput, now: Date, schedule: NoticeSchedule = DEFAULT_NOTICE_SCHEDULE): BillingNotice[] {
  const out: BillingNotice[] = [];
  const add = (n: Omit<BillingNotice, "neutralText">) => out.push({ ...n, neutralText: NEUTRAL_NOTICE_TEXT });

  if (input.status === "trialing" && input.trialEndsAt && new Date(input.trialEndsAt) > now) {
    const end = input.trialEndsAt;
    const days = daysUntil(end, now);
    const id = `trial-ending:${day(end)}`;
    if (input.method) {
      if (days <= schedule.trialEndingNoticeDays && !input.cancelAtPeriodEnd) {
        add({
          id, kind: "trial-ending", severity: "info", date: end, action: "view-plan", dismissible: true,
          text: `Your trial ends on ${dateText(end)}. Your ${input.method.label} is charged then. Cancel before then and you pay nothing.`,
        });
      }
    } else {
      const severity: NoticeSeverity = days <= 1 ? "urgent" : days <= schedule.trialEndingEmailDays ? "warning" : "info";
      const bonus = input.earlyCardBonusAvailable && input.earlyCardBonusDays > 0
        ? ` Add one before then and get ${input.earlyCardBonusDays} extra days.` : "";
      add({
        id, kind: "trial-ending", severity, date: end, action: "add-payment-method", dismissible: severity !== "urgent",
        text: `Your trial ends on ${dateText(end)}. Add a payment method to keep Pro. Without one you move to the Free plan and your data is kept.${bonus}`,
      });
    }
  }

  if (input.status === "past_due") {
    const final = input.retryCount >= 3;
    const date = input.nextRetryAt;
    const text = final && date
      ? `Your last payment did not go through. If it is not fixed by ${dateText(date)}, your account moves to the Free plan. Update your payment method to keep Pro.`
      : date
        ? `Your last payment did not go through. We try again on ${dateText(date)}. Update your payment method to keep Pro.`
        : "Your last payment did not go through. Update your payment method to keep Pro.";
    add({
      id: `payment-failed:${day(input.currentPeriodEnd ?? input.trialEndsAt ?? "unknown")}`,
      kind: "payment-failed", severity: "urgent", date, action: "update-payment-method", dismissible: false,
      text,
    });
  }

  if (input.endedForPayment) {
    const ended = input.endedForPayment.canceledAt;
    if (now.getTime() - new Date(ended).getTime() < 30 * DAY) {
      add({
        id: `payment-retries-ended:${day(ended)}`, kind: "payment-retries-ended", severity: "urgent",
        date: ended, action: "view-plan", dismissible: false,
        text: "We could not take your payment, so your account is on the Free plan. Your data is kept. You can start Pro again from your account page.",
      });
    }
  }

  if (input.cancelAtPeriodEnd && (input.status === "active" || input.status === "trialing")) {
    const end = input.status === "trialing" ? input.trialEndsAt : input.currentPeriodEnd;
    if (end) {
      add({
        id: `cancels-on:${day(end)}`, kind: "cancels-on", severity: "info", date: end, action: "resume", dismissible: true,
        text: `Your subscription ends on ${dateText(end)}. You keep Pro until then.`,
      });
    }
  }

  if (input.status === "active" && input.interval === "year" && !input.cancelAtPeriodEnd && input.currentPeriodEnd) {
    const days = daysUntil(input.currentPeriodEnd, now);
    if (days <= schedule.renewalReminderDays && new Date(input.currentPeriodEnd) > now) {
      add({
        id: `renewal-coming:${day(input.currentPeriodEnd)}`, kind: "renewal-coming", severity: "info",
        date: input.currentPeriodEnd, action: "view-plan", dismissible: true,
        text: `Your yearly plan renews on ${dateText(input.currentPeriodEnd)}.`,
      });
    }
  }

  if (input.method && (input.status === "trialing" || input.status === "active")) {
    const expires = cardExpiry(input.method.expMonth, input.method.expYear);
    const nextCharge = input.status === "trialing" ? input.trialEndsAt : input.currentPeriodEnd;
    const soon = expires.getTime() - now.getTime() <= schedule.methodExpiringDays * DAY;
    const beforeCharge = !!nextCharge && expires < new Date(nextCharge);
    if ((soon || beforeCharge) && !input.cancelAtPeriodEnd) {
      add({
        id: `method-expiring:${day(expires.toISOString())}`, kind: "method-expiring", severity: "warning",
        date: expires.toISOString(), action: "update-payment-method", dismissible: true,
        text: expires < now
          ? `Your ${input.method.label} has expired. Update it to keep Pro.`
          : `Your ${input.method.label} expires on ${dateText(expires.toISOString())}. Update it to keep Pro.`,
      });
    }
  }

  return out.sort((a, b) => order[a.severity] - order[b.severity]);
}
