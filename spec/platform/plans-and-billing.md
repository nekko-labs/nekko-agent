---
title: Nekko Cloud plans and billing, behind a team-only switch
area: platform
status: in-progress
---

# Nekko Cloud plans and billing

Tracking: [#2724](https://github.com/nekko-labs/nekko-agent/issues/2724). Decision: [0092](../../docs/decisions/0092-unreleased-cloud-features-sit-behind-a-team-switch.md). Plans and prices: [spec-web-and-hosted.md §6](../../spec-web-and-hosted.md).

## Goal

Someone on the free plan can subscribe to Nekko Cloud Pro, then manage or cancel it themselves, without anyone setting a plan by hand. Until launch none of it is visible: billing starts **off** and only the Nekko Agent team can switch it on.

## The switch

- Each unreleased Cloud feature has a switch with three states: **off** (the default, and what an unset switch means), **team** (only Nekko team accounts see it), **on** (everyone, signed in or not).
- A Nekko team account is one whose email is on the team list (philip, davide, travis and matt @nekkolabs.com; `NEKKO_STAFF_EMAILS` replaces it) **and** whose address was proven at sign-in (an emailed code or a provider's verified email). Typing the address is not enough. An account made before this existed becomes a team account the next time it signs in.
- To turn billing on: sign in to Nekko Cloud in the app with a team email, then use **Plans and billing** under the account in Settings > Sync. Everyone else never sees the switch, and its routes answer 404 to them.
- A feature the service can't run stays hidden whatever the switch says: billing needs Stripe keys on the service.

## Price, trial and offers (#3935)

Billed by **Nekko Labs LLC**. All of this is data in the `billing` section of [`packages/shared/src/plan-catalog.json`](../../packages/shared/src/plan-catalog.json), for Philip to review and change; nothing below is hard-coded. The Cloud API reads a copy (`apps/nekko-agent-api/src/billing-config.json`; a test fails when the two differ), and the Stripe setup script creates the matching products, prices and coupons.

- **Pro**: $20 a month or $180 a year ($15 a month, 25% off), after a **14-day free trial** of Pro. The card is collected up front.
- **Offers** are named codes. Two kinds: *percent* (a percentage off for a number of months, a Stripe coupon) and *trial* (free days in place of the standard trial, so "first month free" is a 30-day trial). Each has `active` and an optional `expires`; an inactive, expired or unknown code is ignored and checkout is the standard one.
  - `founder` (active): 40% off the first year, for the beta list.
  - `card` (active): first month free, for the business card.
  - Inactive until Philip switches them on: `show-hn`, `localllama`, `creator`, `newsletter` (copy a row per creator, for example `creator-jane`).
- Checkout always starts with the trial. A percent offer is pre-applied as a coupon (Stripe does not allow a code box and a pre-applied discount together, so that checkout has no code box); every other checkout keeps `allow_promotion_codes`. The code is kept on the subscription (`offer_code` metadata) for reporting.

## Discount links

- `nekkoagent.com/go/<code>` (for example `/go/card`, `/go/founder`) is one static page. It looks the code up in the catalog, and for a live offer or a friend's invite link (`/go/r-<code>`, see referrals) it saves the code in **this browser's local storage for 30 days** and says what it gives, with buttons for Download, Open Nekko Agent (`nekko-agent://offer?code=<code>`) and See pricing. An unknown, inactive, expired or malformed code is not saved, and the page says the link is not active and points at the ordinary download and pricing.
- The pricing page shows the saved offer ("Founder offer: 40% off your first year.") with **Forget this code**. Nothing is shown for a code that no longer works.
- The desktop and web app keep the code the same way: the deep link saves it (a toast confirms), and **Upgrade** in Settings > Sync shows "Offer card applies at checkout" with Remove, or **Have a code?** to type one. The code is sent only with the checkout request; the Cloud API decides what it is worth. A code it does not honour is dropped and checkout is the standard one.
- Privacy: the code is saved only because the visitor opened the link, stays on their device, and is never sent to analytics (`/go/<code>` is reported as `/go`, also for referrers). `/go/` is `noindex` and disallowed in robots.txt. The privacy policy says so.

## Referrals

- Every paying account (Pro or Enterprise) has a personal code (`r-` and eight letters or digits, made on first use) and link, `nekkoagent.com/go/r-xxxxxxxx`. Settings > Sync shows it under **Invite friends** with Copy link, how many friends joined and how many credits were earned this year.
- A friend who opens the link gets their code saved (like any discount link) and, once signed in, the app attributes the account to the inviter (`PUT /v1/referrals/attribution`; checkout does it again if the app did not). The first inviter stays; nobody can invite themselves (also a database check); an account that already pays is not attributed.
- The friend's checkout starts with **30 free days** instead of the standard 14 ("first month free"). The inviter gets **one month of credit** (the monthly price, $20) as a negative Stripe customer balance, applied to their next invoices, on the friend's **first paid invoice** (`invoice.paid` with an amount above zero, so the free trial does not count). At most **12 credits in any 365 days**; an invite past the cap earns nothing and is not retried later.
- Idempotent: one `referral_credits` row per referred account claims the invoice (a repeated or later event finds it), and the Stripe call carries an idempotency key. If Stripe fails the webhook answers 500, the row stays `pending` and Stripe's retry finishes it. A referrer with no Stripe customer (a plan set by hand) is skipped.
- All terms are catalog data (`billing.referral`: trial days, credit months, cap, prefix, `enabled`). Everything is behind the billing switch.
- Not covered: refunds or chargebacks do not claw a credit back; one person making many accounts is limited only by the cap and by Stripe collecting a card for every trial.

## Paying

- **Pro** is bought through Stripe Checkout (a Stripe-hosted page in the browser). Promotion codes are accepted (or one is pre-applied, see above). Checkout takes `plan`, an optional `interval` (`month` by default, or `year`) and an optional `code`. One subscription per account: an account already on Pro or Enterprise is sent to manage it instead.
- **Enterprise** (stored as the plan `team`; called Team until 2026-11-22) is "talk to us" (hello@nekkoagent.com) until seats can be given to an organization's members. An Enterprise plan is still set by hand.
- **Manage billing** opens Stripe's Customer Portal: card, invoices, cancel. A plan set by hand has nothing to manage there.
- After paying, the browser lands on a short "You're all set" page; the app shows the new plan on its next refresh.
- The plan follows Stripe, not the event that announced it: every subscription event makes the service ask Stripe what the customer pays for now. A failed card keeps the plan while Stripe retries (past due); when Stripe gives up, the account drops to Free. Data is not deleted on a downgrade: reading, revoking and deleting synced data never depend on the plan.
- Deleting the account deletes the Stripe customer first, which cancels the subscription at once. If Stripe can't be reached, nothing is deleted and the app can try again.

## Setting up Stripe

`node scripts/stripe-setup.mjs` (a dry run by default) creates, from the catalog: the product `nekko-cloud-pro`, the monthly and yearly prices (lookup keys `nekko_pro_monthly` and `nekko_pro_yearly`), and for each percent offer a coupon `nekko-<code>` and a promotion code (inactive where the offer is inactive). Trial offers need nothing in Stripe. It is idempotent (fixed ids and lookup keys), reads `STRIPE_SECRET_KEY` from the environment only (inject it with `hypergate run`), and never edits what Stripe already holds: a price or coupon that disagrees with the catalog is reported and the script exits 2. `--apply` creates what is missing and prints the `fly secrets set` line with the price ids (`STRIPE_PRICE_PRO`, `STRIPE_PRICE_PRO_YEARLY`). The webhook endpoint (add `invoice.paid` to the events), the Customer Portal and tax settings stay manual in the dashboard.

## Privacy and security

- Stripe holds the card; the service stores only the Stripe customer id. Stripe sees the account's email and id.
- Webhooks are accepted only with a valid Stripe signature from the last five minutes.
- Turning a switch is logged with the feature and state, and the switching account is recorded on the switch.

## Status

- Implemented: switches, team accounts, Checkout, Portal, webhook and account deletion in the Cloud API (`apps/nekko-agent-api`, `src/features.ts`, `src/billing.ts`), with tests against a stand-in Stripe.
- Implemented (desktop and Local Web UI): under the account in Settings > Sync, **Upgrade** with the Pro price on Free and **Manage billing** on a paid plan, both opening Stripe in the browser; the plan refreshes when the window comes back. Team accounts also see **Plans and billing: Off, Team only, Everyone** there (Everyone asks first). While billing is off nothing links to plans: the "See plans" buttons in Sync and Organization are gone, since nekkoagent.com/pricing doesn't exist yet; Organization's points to the Upgrade row once billing is on.
- Implemented (#3187): the sign-in walkthrough's Choose a plan step. With billing on for the account, Pro there opens the same Stripe Checkout; with billing off it runs a test checkout that charges nothing and changes no plan ([the walkthrough](nekko-cloud-sign-in-walkthrough.md)).
- Implemented (#3192): a pricing page on nekkoagent.com (still noindex, not linked from nav or sitemap) that renders tiers and the full comparison from `packages/shared/src/plan-catalog.json` via the build. Pro's price comes from the billing API at runtime; until billing is on the page shows "Coming soon" for Pro under the not-yet banner.
- Implemented (#3935): $20 and $180 prices, the 14-day trial and the offers as catalog data; checkout with trial, yearly interval and a pre-applied code.
- Implemented (#3935): `/go/<code>` and the saved offer on the pricing page; the app saves the code from `nekko-agent://offer` or a typed code and sends it with checkout (`cloud:billingCheckout` takes the code and interval).
- Implemented (#3935): referral codes and links, attribution, credit on the first paid invoice with the cap, and Invite friends in Settings > Sync (migration 0023).
- Implemented (#3935): `scripts/stripe-setup.mjs`, tested against a stand-in Stripe. Never run against a real account yet.
- Planned: a docs page at launch; phones; Enterprise seats per organization.
- Not done, needs Philip: a Stripe account, then `scripts/stripe-setup.mjs --apply` for the product, prices, coupons and promotion codes, the webhook endpoint (with `invoice.paid`), and the secrets on Fly. No live charge has been made.
