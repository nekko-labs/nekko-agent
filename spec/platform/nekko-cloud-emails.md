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
| `trial_started` | Pro trial begins | Tells them what they have and when it ends |
| `trial_ending` | 3 days before trial ends | Different copy with/without a saved card; early-card bonus shown only when present in event data |
| `trial_converted` | Trial ends and first invoice is paid | Subscription is now active |
| `trial_expired` | Trial ends, no card, account drops to Free | Data is kept; can upgrade later |
| `payment_method_added` | Card saved to account | Confirms the card; shows early-card bonus days when non-zero |
| `invoice_paid` | Payment succeeds | Receipt with invoice number, total, link to view/download |
| `payment_failed` | A payment attempt fails (one email per attempt) | Tells them the amount, next retry date, link to update card |
| `plan_changed` | Plan or interval changes | From/to plan names, effective date |
| `subscription_canceled` | Subscription canceled | Access-until date; how to resume |
| `subscription_ended` | The period of a canceled subscription ran out, or payment retries ran out | Says which, that the account is on Free and the data stays. Sent once per subscription |
| `subscription_resumed` | Canceled subscription resumed | Confirms Pro is active again |
| `renewal_reminder` | 30 days before an annual subscription renews | States renewal date, charge amount, how to cancel; sent once per period (`renewal_reminder_sent_at` guard); California ARL requires 15-60 days notice for automatic annual renewals |
| `account_closing` | Account scheduled for deletion (14-day grace) | Delete date; sign in to cancel; delete now option |
| `account_reopened` | Account restored by signing in during grace period | Confirms everything is as they left it |
| `account_deleted` | Account permanently deleted | Confirms deletion; says invoices are retained for tax law; must be sent before suppression is applied (see privacy note below) |

## Privacy boundaries

- **No address in the log.** The `lifecycle_email_log` table stores user_id, kind, key and sent_at. No email address, no message body.
- **user_id nulled on deletion.** When a user row is deleted, the `user_id` column in `lifecycle_email_log` is set to null by a foreign key cascade (`on delete set null`). The `(kind, key)` dedup key still holds.
- **Suppression check.** Before every send, the address hash is checked against `email_suppressions`. If it matches, the email is silently skipped. No log entry is made.
- **account_deleted ordering.** The suppression record is added during account deletion. The `account_deleted` email must be raised by the caller BEFORE the deletion transaction writes the suppression. If it arrives after, the send is silently skipped (acceptable fail-safe). Callers that need the confirmation guaranteed must raise the event before suppression.
- **No remote resources.** No images, no tracking pixels, no remote stylesheets. Colors are hard-coded hex values.
- **No marketing.** None of these emails is marketing. No unsubscribe link is included.
- **Never throws.** `sendLifecycleEmail` catches all errors, logs the event kind (not the address), and returns. The caller is never interrupted by an email failure.

## Module layout

| Path | Purpose |
| --- | --- |
| `apps/nekko-agent-api/src/lifecycle-events.ts` | Shared event types and `LifecycleSink` contract |
| `apps/nekko-agent-api/src/emails/layout.ts` | HTML/text shell, color tokens, money/date formatters |
| `apps/nekko-agent-api/src/emails/templates.ts` | One typed function per event kind |
| `apps/nekko-agent-api/src/emails/index.ts` | `sendLifecycleEmail` and `createLifecycleSink` |
| `apps/nekko-agent-api/migrations/0026_email_log.sql` | The idempotency log table |
| `apps/nekko-agent-api/scripts/email-preview.mjs` | Renders all templates to HTML files for review |
| `apps/nekko-agent-api/src/emails/index.test.ts` | Idempotency, suppression, template rendering, welcome wire |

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
- All 16 event templates (added `renewal_reminder`, then `subscription_ended`)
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
- Postal address in `DEFAULT_EMAIL_SETTINGS` (marked EDIT in layout.ts; needs Philip before launch)
- End-to-end test with a real Resend key
