---
title: "User lifecycle: search to sign-up and email pipeline"
area: product
status: in-progress
---

# User lifecycle: search to sign-up and email pipeline

Tracking: Floop #4627. Design: [nekko-designs/user-lifecycle-diagram.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/user-lifecycle-diagram.html). Billing storyboards (every story with its emails, notices, notifications and motion): [nekko-designs/billing-storyboards-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/billing-storyboards-design.html). QA guide: [docs/runbooks/email-and-lifecycle-review.md](../../docs/runbooks/email-and-lifecycle-review.md).

## Intent

Document every stage from first contact through account deletion: the pages users see, the emails they receive, the code that sends them, and what is live versus simulated or planned. This spec is the source of truth for Travis's email and UX review.

## Two modes

**Today (beta only):** The invite gate is active (`NEKKO_ACCOUNTS_ALLOWED_DOMAINS`). Everyone outside the beta sees Coming soon and can join the waitlist. Beta testers get the full sign-in walkthrough with a simulated Pro trial. All billing uses the simulated provider; a "Test mode" tag appears throughout. Lifecycle emails are built but most are not yet wired to billing events.

**At launch:** Open sign-up. Real trial (card-free). Stripe replaces the simulated provider. All 17 lifecycle emails are live and wired.

## Main flow

```mermaid
flowchart LR
  A[Discover\nsearch / AI / /go links] --> B[Website\nnekkoagent.com]
  B --> C{Beta today?\nor open launch?}
  C -- Today: not beta --> D[Coming soon\n+ waitlist signup]
  C -- Today: beta invite --> E[Sign-in walkthrough\nWelcome / Account / Plan]
  C -- At launch --> E
  D -- Confirmation email --> D2[Waitlist: confirmed]
  D2 -- Team sends beta invite --> E
  E -- account_created email --> F[App use\nDesktop / Local Web UI / phones]
  F --> G[Trial starts\ntrial_started email]
  G --> H{Trial end}
  H -- with card --> I[trial_converted\ninvoice_paid]
  H -- no card --> J[trial_expired\ndrops to Free]
  I --> K[Active Pro subscription\ninvoice_paid, renewal_reminder]
  K --> L{Change?}
  L -- plan change --> M[plan_changed email]
  L -- payment fails --> N[payment_failed email\nretries]
  L -- cancel --> O[subscription_canceled\naccess until period end]
  O --> P[Resume? subscription_resumed]
  K --> Q[Close account\n14-day grace period]
  Q -- sign in --> R[account_reopened]
  Q -- grace expires or delete now --> S[account_deleted\nsuppression applied]
```

## Stages

### 01 Discover

Entry channels: search engines (robots.txt, sitemap.xml), AI answer engines (llms.txt, llms-full.txt), social and press links, /go/CODE discount or offer links, referral links (/go/r-CODE from paying users at launch), word of mouth.

No emails in this stage.

### 02 Website

Pages: `apps/website/index.html`, `pricing.html`, `beta.html`, `download.html`, `go.html`, `docs/`. At launch: adds `account.html` (web billing console), `terms.html`, `subscription-terms.html`, `dpa.html`, `subprocessors.html`.

The /go/CODE page asks the Cloud API if the code is valid; a valid offer is saved to localStorage for 30 days. An invalid or expired code is not saved and the page says the link is not active.

### 03 Waitlist / Coming soon (Today)

Non-beta visitors: a "Coming soon" surface with a waitlist form. Beta visitors: proceeds to sign-in.

**Waitlist signup flow:**
1. Email entered in `beta.html` form (or in-app via `list: "app"`).
2. `POST /v1/signups` (`signups.ts`) records the row; `marketing` and `policyVersion` fields captured.
3. Confirmation email sent by `confirmations.ts` via Resend; rate-limited to once per day.
4. User clicks confirm link (GET then POST, to defeat scanner auto-clicks); row status becomes `confirmed`.
5. Unconfirmed rows older than 30 days are purged by `retention.ts`.

**Emails in this stage:**

| Email | Trigger | Sender | Type |
|---|---|---|---|
| Beta confirmation | `POST /v1/signups` (list: beta) | Resend | Transactional, with List-Unsubscribe header |
| App updates confirmation | `POST /v1/signups` (list: app) | Resend | Transactional, with List-Unsubscribe header |

Status: built. Needs `RESEND_API_KEY` set; emails are skipped otherwise.

### 04 Invite gate (Today)

`NEKKO_ACCOUNTS_ALLOWED_DOMAINS` / `NEKKO_ACCOUNTS_ALLOWED_EMAILS` env vars. Email must match exactly (case-insensitive; no subdomain wildcards). Non-matching sign-in attempts get 403 `account-not-available`. Desktop and iPhone show "Nekko Cloud is invite-only for now. This account isn't on the list yet." Status: built in API; production env vars not yet set.

### 05 First sign-in walkthrough

Animated window (`CloudSignIn`). Design: `nekko-designs/cloud-welcome-walkthrough-design-v3.html`. Spec: `spec/platform/nekko-cloud-sign-in-walkthrough.md`.

Steps (first run): Welcome -> Account -> You're in -> Choose a plan -> Sync (at launch) -> All set.

**Today:** Plan step shows the test checkout (Stripe test card animation, no real charge, "Test mode" tag, test-price placeholder). Sync step is skipped; "All set" shows "Free plan, Pro checkout was a test."

**At launch:** Plan step opens real Stripe Checkout in the browser; walkthrough waits. Sync step appears; user turns on sync and saves the recovery key.

**Emails in this stage:**

| Email | Trigger | Sender | Type |
|---|---|---|---|
| Sign-in OTP code | Supabase auth when user enters email | Supabase auth (Resend via custom SMTP when configured) | Transactional |
| account_created | First sign-in creates user row; sent once per account | Resend | Transactional |

Status: OTP via Supabase's built-in mailer until custom SMTP is configured (`docs/runbooks/cloud-sign-in-providers.md`). Welcome letter is a draft pending Philip's wording (Floop #4593). Postal address in email footer marked EDIT in `emails/layout.ts`.

### 06 Trial (at launch)

`POST /v1/billing/trial` starts a Pro trial; no card required. One trial per verified email (SHA-256 hash in `trial_email_hashes`). Early-card bonus: adding a card during the trial extends it by `NEKKO_BILLING_EARLY_CARD_BONUS_DAYS` days.

**Emails in this stage:**

| Email | Trigger | Sender | Type |
|---|---|---|---|
| trial_started | Pro trial begins; with a method it names the method charged on the end date, without one it asks for a method before the end date | Resend | Transactional |
| payment_method_added | Card added to account; mentions early-card bonus days if granted | Resend | Transactional |
| trial_ending | The configured days before the trial ends (default 3, set per billing country by `NEKKO_BILLING_NOTICE_SCHEDULE`); two variants: with card (charge date, amount, cancel URL) and without card (add a method to keep Pro, else Free and the data is kept); none for a trial already set to cancel | Resend | Transactional |

Status: templates built; billing events wired to lifecycle emails (#4291).

### 07 Convert or expire

**With card:** trial ends, first invoice is paid, subscription becomes active. Emails: `trial_converted`, `invoice_paid`.

**Without card:** trial ends, account drops to Free. Data is kept. User can upgrade at any time. Email: `trial_expired`.

**Canceled during the trial:** nothing is charged. The account drops to Free on the end date and `subscription_ended` (reason `canceled`) is sent. No charge reminder goes out.

Every billing email, its in-app notice, desktop notification and phone push is in the inventory in [Nekko Cloud lifecycle emails](../platform/nekko-cloud-emails.md#inventory-email-notice-desktop-notification-phone-push).

### 08 Active subscription

Screens: Settings > Account > Billing (desktop and Local Web UI), `nekkoagent.com/account/billing` (web; phones link here to pay because Apple and Play Store rules do not allow in-app purchase of subscriptions).

Invoices are numbered `NL-YYYY-NNNNNN`, viewable and downloadable as HTML and PDF (`invoice-renderer.ts`). Company accounts: legal name, tax ID and billing address on invoices. EU B2B with VAT ID: reverse-charge wording.

**Emails in this stage:**

| Email | Trigger | Sender | Type |
|---|---|---|---|
| invoice_paid | Each successful payment | Resend | Transactional |
| renewal_reminder | The configured days (default 30) before an annual subscription renews; once per period | Resend | Transactional (California ARL required for annual plans) |
| payment_failed | Payment fails; states amount, retry date, update-card URL; the last failure says the account moves to Free instead | Resend | Transactional |

### 09 Plan changes

Change plan or interval from Settings > Account > Billing. Proration preview shown before confirming. Enterprise ("team" plan internally) is "email us" until seat billing is built.

| Email | Trigger | Sender | Type |
|---|---|---|---|
| plan_changed | Plan or interval changes; states from/to plan names and effective date | Resend | Transactional |

### 10 Cancel and resume

Cancel: Settings > Account > Billing > Cancel subscription. No retention maze; one optional reason question. Pro access continues until end of period. Resume: same page at any time.

FTC click-to-cancel compliance: cancellation is as easy as sign-up.

| Email | Trigger | Sender | Type |
|---|---|---|---|
| subscription_canceled | Subscription canceled; states access-until date, how to resume | Resend | Transactional |
| subscription_resumed | Canceled subscription resumed | Resend | Transactional |

### 11 Close, reopen, delete

Close account: Settings > Account > Close account. Billing canceled immediately. 14-day grace period: signing in restores the account. "Delete now" skips the grace period (hard delete, `DELETE /v1/account`).

Data export: `GET /v1/account/export` (GDPR Art. 15/20), rate-limited to 3 per hour.

Invoices are retained beyond deletion for the tax-law period (GDPR Art. 17(3)(b)).

`account_deleted` must be raised BEFORE the deletion transaction writes the suppression record. If it arrives after, the send is silently skipped (acceptable fail-safe).

| Email | Trigger | Sender | Type |
|---|---|---|---|
| account_closing | Account scheduled for deletion; states delete date; sign in to cancel | Resend | Transactional |
| account_reopened | Account restored by signing in during grace period | Resend | Transactional |
| account_deleted | Account permanently deleted; sent before suppression is applied | Resend | Transactional |

Status: templates built; account closure events raised in `account-management.ts` and wired to lifecycle sink.

## Email system

All 15 lifecycle event templates live in `apps/nekko-agent-api/src/emails/templates.ts`. They are plain functions mapping event data to `{subject, text, html}`. No external resources, no tracking pixels, all colors are hard-coded hex values from the design system.

Idempotency: `lifecycle_email_log` table (migration 0026) with a `(kind, key)` unique constraint. `sendLifecycleEmail` catches all errors and never throws, so a failed send never interrupts the caller.

Suppression: address hash checked against `email_suppressions` before every send. A match means silent skip.

Preview all templates locally: `node apps/nekko-agent-api/scripts/email-preview.mjs` (requires `npm run build` in `apps/nekko-agent-api` first). See `docs/runbooks/email-and-lifecycle-review.md` for the full preview and QA process.

## Planned work not yet built

| Item | Status | Notes |
|---|---|---|
| Coming soon gate for non-beta users | In progress | Agent M (Floop #4627 decision 2) |
| Philip's personalized welcome letter | Planned | Floop #4593 |
| Postal address in email footer | Planned | Marked EDIT in `emails/layout.ts` |
| Custom SMTP for Supabase OTP emails | Planned | Setup in `docs/runbooks/cloud-sign-in-providers.md` |
| NEKKO_ACCOUNTS_ALLOWED_DOMAINS set in production | Planned | Philip step |
| Stripe live swap | Planned | Agent J |
| Newsletters via admin dashboard | Planned | Agent N (Floop #4627 decision 4) |
| Push notifications for team | Planned | Agent N (Floop #4627 decision 5) |
| EU/UK VAT registration | Planned | Philip and accountant |

## Bugs and inconsistencies found during mapping

1. ~~`payment_failed` event not raised in the simulated provider.~~ Fixed: it is raised for every failed attempt, one email each, and `subscription_ended` covers retries running out and a canceled period ending.

2. **Supabase OTP emails use Supabase's built-in mailer** (only reaches Supabase org members in test), not the Resend custom SMTP. Until `scripts/supabase-auth-config.mjs` is applied to production with a Resend SMTP password, real users cannot receive sign-in codes.

3. **Postal address missing from email footer.** `DEFAULT_EMAIL_SETTINGS` in `emails/layout.ts` has a `postalAddress` field marked EDIT. CAN-SPAM and GDPR require a valid physical address on commercial email. This needs Philip to supply it before launch.

4. **Welcome letter copy is a placeholder draft.** The `tplAccountCreated` function sends copy written by the agent, with a comment "EDIT: Philip - feel free to rewrite this in your own voice." This should be personalized before the first real user receives it.

5. **`NEKKO_ACCOUNTS_ALLOWED_DOMAINS` not set in production** (noted in `nekko-cloud-invite-only.md`). Without it, the invite gate is not active and any email can create an account.

6. **Referral link generation deferred.** The referrals feature exists in the billing spec and simulated provider but is behind `NEKKO_REFERRALS_ENABLED`. No referral email exists yet; a joining-notification email to the referrer is not in the template list.
