---
title: "Nekko account: surfaces, states and account lifecycle"
area: platform
status: in-progress
---

# Nekko account

Decision: [0151](../../docs/decisions/0151-one-nekko-account-managed-in-the-app-and-on-the-web.md). Plans spec: [plans-and-billing.md](plans-and-billing.md). Data rights spec: [nekko-cloud-data-rights.md](nekko-cloud-data-rights.md).

Implementation: task F (desktop and Local Web UI), G (web account pages at nekkoagent.com/account), H (phone apps).

Designs:
- Desktop app and Local Web UI: [nekko-designs/account-and-billing-design.html](../../nekko-designs/account-and-billing-design.html)
- Web: [nekko-designs/web-account-design.html](../../nekko-designs/web-account-design.html)
- Phone: [nekko-designs/phone-account-design.html](../../nekko-designs/phone-account-design.html)

## What a Nekko account is

A person signs in once and gets one Nekko account. Nekko Cloud is the service
the account unlocks (Relay, encrypted sync, cloud machines, the Pro plan). The
account name is "Nekko account"; the service name is "Nekko Cloud". These are
not the same thing and the UI never conflates them.

## Where account management lives

| Surface | URL / location | Who uses it |
|---|---|---|
| Desktop app | Settings > Account | Primary surface for desktop users |
| Local Web UI | Settings > Account (same renderer as desktop) | Same as desktop |
| Web | nekkoagent.com/account | Phone users paying, lost-device access, company buyers, accountants |
| iPhone | Settings > Account (read-only plan, in-app delete) | iOS users; billing links open Safari |
| Android | Settings > Account (read-only plan, in-app delete) | Android users; billing links open browser |

The web pages at nekkoagent.com/account are the renamed existing console
(`/console` redirects to `/account`). The nav item in the app previously
called "Sync account" and the "Nekko Cloud" section are replaced by one
"Account" section. Sync behavioral controls (what to sync, encryption) stay
in a separate "Sync" section.

## Settings navigation change

Old (before task F): Settings > Sync account, Settings > Nekko Cloud (team-only).

New: Settings > Account (plan, billing, devices, privacy, close account),
Settings > Sync (what to sync, encryption key).

## Plan states and what the UI shows

| State | Plan badge | Key UI |
|---|---|---|
| Free | "Free" (neutral) | "Start Pro trial" button |
| Trial, no card | "Trial" (warning) | Days left, "Add a card and get +N days", trial-end date |
| Trial, card on file | "Trial" (warning) | Converts date and amount, Update payment method |
| Active monthly | "Pro" (accent) | Renews date and amount, "Switch to yearly" |
| Active yearly | "Pro" (accent) | Renews date and amount |
| Cancels at period end | "Pro" (muted) | Access-until date, "Resume subscription" |
| Past due | "Pro" (danger) | Payment failed banner, "Update payment method" |

Every plan state shows a "Test mode" tag in Petrol (info) while the simulated
billing provider is active (`NEKKO_BILLING_PROVIDER=simulated`).

## Legal UX requirements in every billing surface

The following must appear next to any button that starts a trial or a paid plan:

- What happens at trial end (conversion to paid, or drop to Free without card)
- The renewal price and interval (from the API, never hard-coded)
- That it renews until cancelled
- How to cancel (Settings)
- Links to Terms, Subscription terms and Privacy policy

EU/UK consumers: before confirming a paid action, an express request to start
at once and an acknowledgement that the 14-day withdrawal right ends when the
service starts. Wording is a placeholder pending lawyer review.

Prices and renewal amounts come from the billing API at runtime. No price or
trial length is hard-coded in the UI. Bonus days shown as "+N days" where N
comes from the API.

**Tax-inclusive prices (EU Price Indication Directive, Floop #4636):** All price
displays must prefer `billing.display.monthly` / `billing.display.yearly` over
the raw catalog price when non-null. The `taxLabel` field (e.g. "incl. 20% EU
VAT") must be shown next to the amount.

**Withdrawal button (Directive (EU) 2023/2673, Floop #4638):** When
`billing.withdrawal.eligible === true`, show a clearly labelled **"Withdraw from
contract here"** button (not hidden, not in fine print). This button must be
present in Settings > Account (desktop/Local Web UI) and at nekkoagent.com/account.
Clicking it shows a 2-step confirmation before calling `POST /v1/billing/withdraw`.
On success show a confirmation message; the account moves to canceled.

Cancellation is at most: one optional reason question, then confirm. No
retention flow. No guilt copy. No hidden button.

## Payment method

In simulated billing mode: a test card picker with named outcomes (success,
insufficient funds, decline). No real card fields.

In live mode: an external Stripe Checkout page opened in the browser. No card
fields in the app itself.

Adding a card during the trial earns a bonus ("+N days", value from the API).

## Invoices

Invoices are numbered sequentially per seller (`NL-YYYY-NNNNNN`). Each
invoice snapshots the seller and buyer details at the time it was issued.
Invoices carry a stable URL at nekkoagent.com/invoices/NL-YYYY-NNNNNN for
sharing.

Invoices survive account deletion for tax-law retention (GDPR Art. 17(3)(b)).
The privacy policy says so.

EU B2B with a valid VAT ID: the tax line is replaced with a reverse-charge
note ("VAT 0% - Reverse charge").

## Billing details

Personal or "Buying for a company". Company fields: legal name, tax ID type
and value, billing address, invoice email. Validation is inline; submission is
blocked while errors are present.

Where required by the buyer's country (e.g. Japan), prices are shown tax-
inclusive on invoices. The tax line is itemized before the total.

## Account closing and deletion

Two in-app paths (required by Apple 5.1.1(v) for iOS; provided on all
platforms for consistency):

1. **Close account (14-day grace)**: subscription cancelled at once, no
   further charges. Account and data deleted after 14 days. Signing in during
   the grace period shows a "Reopen account?" prompt.

2. **Delete now**: immediate and permanent. Requires email confirmation.

Both paths are available in-app on iOS and Android (not just on the web).

What is deleted: account, sign-in, synced chats and files, subscription.
What is kept: invoices and payment records (7 years, tax law).

The close-account screen names exactly what is deleted and what is kept, the
grace period duration and how to undo it, before asking for confirmation. No
guilt copy.

## Privacy and consent

Reachable from Settings > Account > Privacy and data (desktop/web) and
Settings > Account > Delete account / Download my data (phone):

- Product update emails toggle (withdraw at any time)
- Usage reports toggle (withdraw at any time)
- Download my data (self-serve export, `GET /v1/account/export`)
- Signed-in devices list with Sign out / Sign out all others

## Phone-specific notes

- Plan view is read-only in the app. Billing changes open the web.
- "Manage billing" link wording depends on store country:
  - US iOS and EU/EEA: may show "Subscribe at nekkoagent.com" where external
    purchase links are permitted.
  - Rest of world iOS: "Manage billing at nekkoagent.com" (management only).
  - Android: "Manage billing at nekkoagent.com" (or external purchase link if
    enrolled in Google's billing pilot).
- In-app account deletion (Apple 5.1.1(v)) is designed in. Both close and
  delete paths are reachable without leaving the app.

## Status

- Task F (desktop and Local Web UI): in progress.
- **Task G (web account pages): shipped in PR #4289. `nekkoagent.com/account` is live. Tracking: Floop #4589.**
  - Sections: Overview, Plan and billing (all states), Invoices, Billing details, Data and consent, Close account.
  - Sign-in: email OTP + OAuth providers.
  - Legal UX: age confirmation, EU/EEA/GB withdrawal waiver, renewal disclosure, all from API (no hard-coded values).
  - Play Store deletion URL: `nekkoagent.com/account/delete`.
  - `/console` staff tools (Organizations, cases, Hypergate setup) remain at `/console`; `/account` links to it for staff.
- Task H (phone apps): planned.
- Billing API (simulated provider): task A.
- Legal pages: task D.
- Welcome letter: task B.
