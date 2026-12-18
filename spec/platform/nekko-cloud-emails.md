---
title: Nekko Cloud lifecycle emails
area: platform
status: in-progress
---

# Nekko Cloud lifecycle emails

## Intent

Every meaningful event in a Nekko account lifecycle sends one plain-text-and-HTML email to the account holder. The emails are transactional (not marketing), say what happened, what it means for them, and the one action to take. They are idempotent: a retry or a code bug never double-sends. Suppressed addresses never receive lifecycle mail.

## When each email goes

| Event kind | When it fires | Notes |
| --- | --- | --- |
| `account_created` | First sign-in creates the user row | The welcome letter; sent once per user |
| `trial_started` | Pro trial begins | Tells them what they have and when it ends. With a method: which method is charged on the end date and how to cancel. Without: add a method before the end date to keep Pro (bonus days only when the event carries them), otherwise the account moves to Free and the data stays. Says we email before it ends |
| `trial_ending` | The configured number of days before the trial ends (`trialEndingEmailDays`, default 3; once; none for a trial already set to cancel) | The subject reads the days left from the event. Different copy with/without a saved card; early-card bonus shown only when present in event data, and the job sends it only while it still applies |
| `trial_converted` | Trial ends and first invoice is paid | Subscription is now active |
| `trial_expired` | Trial ends, no card, account drops to Free | Data is kept; can upgrade later |
| `payment_method_added` | Card saved to account | Confirms the card; shows early-card bonus days when non-zero |
| `invoice_paid` | Payment succeeds | Receipt with invoice number, total, link to view/download |
| `payment_failed` | A payment attempt fails (one email per attempt, per billing period) | Tells them the amount, next retry date, link to update card. On the third and last failure it says the account moves to the Free plan if not fixed by the date, never that we try again |
| `plan_changed` | Plan or interval changes | From/to plan names, effective date |
| `subscription_canceled` | Subscription canceled (a second cancel after a resume sends again) | Access-until date; how to resume |
| `subscription_ended` | The period of a canceled subscription ran out, a canceled trial reached its end date, or payment retries ran out | Says which, that the account is on Free and the data stays. Sent once per subscription |
| `subscription_resumed` | Canceled subscription resumed | Confirms Pro is active again |
| `renewal_reminder` | The configured number of days before an annual subscription renews (`renewalReminderDays`, default 30) | States renewal date, charge amount, how to cancel; sent once per period (`renewal_reminder_sent_at` guard, and the period end is part of the idempotency key); California ARL requires 15-60 days notice for automatic annual renewals |
| `account_closing` | Account scheduled for deletion (14-day grace) | Delete date; sign in to cancel; delete now option |
| `account_reopened` | Account restored by signing in during grace period | Confirms everything is as they left it |
| `account_deleted` | Account permanently deleted | Confirms deletion; says invoices are retained for tax law; must be sent before suppression is applied (see privacy note below) |

Reminder timing is configuration, never code: `NEKKO_BILLING_NOTICE_SCHEDULE` gives each billing country its own days (see [plans and billing](plans-and-billing.md#billing-notices)). No UK date or UK-only copy is written in a template. The UK's subscription rules (the DMCC Act, expected early 2027) are switched on by that setting, after a lawyer has read them.

## Inventory: email, notice, desktop notification, phone push

Every billing lifecycle event, what it sends today, and what the storyboards ([billing-storyboards-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/billing-storyboards-design.html)) show beside it. The email is the durable legal notice; the others are extras. Status words: built, planned, none.

| Event | Email | In-app notice | Desktop notification | Phone push |
| --- | --- | --- | --- | --- |
| Trial started, with method | `trial_started` (built), then `payment_method_added` | none | none | none |
| Trial started, no method | `trial_started`, no-method variant (built) | `trial-ending`, add a method (built) | none | none |
| Method added | `payment_method_added` (built; bonus days when granted) | closes the add-a-method notice | none | none |
| Trial ending, with method | `trial_ending` (built) | `trial-ending`, info (built) | none | none |
| Trial ending, no method | `trial_ending`, no-method variant (built) | `trial-ending`, warning then urgent the last day (built) | the day before (planned) | the day before (planned) |
| Trial converted | `trial_converted`, then `invoice_paid` (built) | none | none | none |
| Trial expired, no method | `trial_expired` (built) | none | none | none |
| Payment failed | `payment_failed`, per attempt (built) | `payment-failed`, urgent (built) | once per notice id (planned) | planned |
| Retries ran out | `subscription_ended`, reason `payment_failed` (built) | `payment-retries-ended`, urgent, not dismissible (built) | once (planned) | planned |
| Yearly renewal near | `renewal_reminder` (built) | `renewal-coming`, info (built) | none | none |
| Renewal paid | `invoice_paid` (built) | none | none | none |
| Plan changed | `plan_changed` (built) | none | none | none |
| Canceled, access until a date | `subscription_canceled` (built) | `cancels-on`, info (built) | none | none |
| Period ran out after cancel, or a canceled trial ended | `subscription_ended`, reason `canceled` (built) | none | none | none |
| Resumed | `subscription_resumed` (built) | none | none | none |
| Withdrawn (EU, EEA, UK) | `contract_withdrawn` (built) | none | none | none |
| Card about to expire | none (see below) | `method-expiring`, warning (built) | none | none |

Account events (`account_created`, `account_closing`, `account_reopened`, `account_deleted`) are not billing and send their own email only.

Phone pushes are a spec only: see [Billing pushes to phones](plans-and-billing.md#billing-pushes-to-phones-planned-not-built). Desktop notifications are planned with the notification settings in the storyboards (turning them off never stops an email).

**No `method_expiring` email.** The storyboard inventory has no row for it, no consumer rule asks for one, and the notice already warns on the plan page. An email would need a card-expiry job and its own once-per-card key that the simulated provider cannot test (it has no real expiry). Revisit with the Stripe integration, where Stripe's own expiring-card handling decides whether we also write one.

## Gaps found and filled in this pass

- A canceled trial was still charged when it ended and was sent a charge reminder. It now ends on Free with `subscription_ended` and gets no charge reminder.
- The third failed payment said "we will try again" although nothing is tried after it. It now says what the notice says.
- A second failed renewal, a second yearly reminder, and a second cancel, resume or plan change were skipped as duplicates because the idempotency key repeated. The keys now carry the period or the time.
- The `trial_ending` subject said "3 days" whatever the schedule. It now reads the days left.
- The trial reminder offered bonus days to a trial that had already received them. Only a trial with no method gets the offer.
- The welcome letter and `trial_started` said Library is on every device. The plan catalog lists that as soon, so they now say "once they ship".

## Privacy boundaries

- **No address in the log.** The `lifecycle_email_log` table stores user_id, kind, key and sent_at. No email address, no message body.
- **user_id nulled on deletion.** When a user row is deleted, the `user_id` column in `lifecycle_email_log` is set to null by a foreign key cascade (`on delete set null`). The `(kind, key)` dedup key still holds.
- **Suppression check.** Before every send, the address hash is checked against `email_suppressions`. If it matches, the email is silently skipped. No log entry is made.
- **account_deleted ordering.** The suppression record is added during account deletion. The `account_deleted` email must be raised by the caller BEFORE the deletion transaction writes the suppression. If it arrives after, the send is silently skipped (acceptable fail-safe). Callers that need the confirmation guaranteed must raise the event before suppression.
- **No tracking.** No tracking pixels and no remote stylesheets. `account_created`, `payment_failed` and `account_closing` use the [customer email design](customer-email-design.md), with one picture from nekkoagent.com at the same address for everyone; the rest have no images. Colors are hard-coded hex values.
- **No marketing.** None of these emails is marketing. The three in the customer email design carry "Unsubscribe from updates", which stops newsletters only; the rest carry no unsubscribe link.
- **A failed send can be tried again.** The log row is removed when Resend refuses or does not answer, so raising the same event again sends it. Nothing retries a one-time event (such as the welcome letter) on its own yet.
- **Never throws.** `sendLifecycleEmail` catches all errors, logs the event kind (not the address), and returns. The caller is never interrupted by an email failure.

## Module layout

| Path | Purpose |
| --- | --- |
| `apps/nekko-agent-api/src/lifecycle-events.ts` | Shared event types and `LifecycleSink` contract |
| `apps/nekko-agent-api/src/emails/layout.ts` | HTML/text shell, color tokens, money/date formatters |
| `apps/nekko-agent-api/src/emails/templates.ts` | One typed function per event kind |
| `apps/nekko-agent-api/src/emails/index.ts` | `sendTransactional` (any one-off transactional email), `sendLifecycleEmail` and `createLifecycleSink` |
| `apps/nekko-agent-api/migrations/0026_email_log.sql` | The idempotency log table |
| `apps/nekko-agent-api/scripts/email-preview.mjs` | Renders all templates to HTML files for review |
| `apps/nekko-agent-api/src/emails/index.test.ts` | Idempotency, suppression, template rendering, welcome wire |
| `apps/nekko-agent-api/src/emails/billing-emails.test.ts` | Each billing email's subject and facts against the matching notice, with and without a method, no amount the data did not supply |

## How task I wires the billing sink

Task I (Floop #4584 phase 3 wiring) passes a `LifecycleSink` to billing and account management:

```ts
import { createLifecycleSink } from "./emails/index.js";
const lifecycleSink = mailer ? createLifecycleSink(db, mailer) : noLifecycleSink;
// Pass lifecycleSink to billing provider event handlers:
billingProvider.onEvent(lifecycleSink);
```

The sink is already wired into `index.ts` and threaded via `ServerOptions.lifecycleSink` to `registerAccount` (the welcome email). Billing events (Floop #4583) pass the same sink when raising trial/payment/invoice events.

## Welcome letter

The `account_created` template is a **draft** pending Philip's personal wording (Floop #4593). The live template is in `apps/nekko-agent-api/src/emails/templates.ts` (`tplAccountCreated`). An editable draft is at `obsurdian/projects/nekko-agent/features/nekko-cloud-launch/welcome-letter.md`.

## Implemented vs planned

**Implemented (Floop #4591 integration pass):**
- The real postal address: `COMPANY_ADDRESS` in layout.ts is the default footer address (#5126), live in production since API v18 (2026-12-17, #5145). `NEKKO_POSTAL_ADDRESS` only overrides it and is unset. Not yet seen in a delivered email
- All 17 event templates (added `renewal_reminder`, then `subscription_ended`, and `contract_withdrawn`)
- `trial_ending` with-card variant updated with charge date, amount and cancel URL (California ARL)
- `renewal_reminder` template and dispatch in `TEMPLATES`; `renewal_reminder_sent_at` column in `sim_subscriptions` (migration 0028); 30-day job in `runTrialJob`
- Welcome letter (`account_created`) false claims removed: "guardrail" tip, "drag a folder", sync scope
- `sendLifecycleEmail` with idempotency and suppression
- Migration 0026 (lifecycle_email_log)
- `LifecycleSink` contract in lifecycle-events.ts
- Welcome email wired to first sign-in in account.ts
- Preview script

**Planned / unverified:**
- Billing event wiring (Floop #4583 agent A raises the events; task I connects them)
- Account closing/deleted events wired from account management (Floop #4585 agent C)
- Philip's personalized welcome letter wording (Floop #4593)
- End-to-end test with a real Resend key
