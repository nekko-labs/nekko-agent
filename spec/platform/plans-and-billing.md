---
title: Nekko Cloud plans and billing, behind a team-only switch
area: platform
status: in-progress
---

# Nekko Cloud plans and billing

Tracking: [#2724](https://github.com/nekko-labs/nekko-agent/issues/2724). Decision: [0092](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0092-unreleased-cloud-features-sit-behind-a-team-switch.md). Plans and prices: [spec-web-and-hosted.md §6](../../spec-web-and-hosted.md).

Storyboards for the whole payment flow, with the email, notice, notification and motion at each moment: [nekko-designs/billing-storyboards-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/billing-storyboards-design.html).

## Goal

Someone on the free plan can subscribe to Nekko Cloud Pro, then manage or cancel it themselves, without anyone setting a plan by hand. Until launch none of it is visible: billing starts **off** and only the Nekko Agent team can switch it on.

## The switch

- Each unreleased Cloud feature has a switch with three states: **off** (the default, and what an unset switch means), **team** (only Nekko team accounts see it), **on** (everyone, signed in or not).
- A Nekko team account is one whose email is on the team list (philip, davide, travis and matt @nekkolabs.com; `NEKKO_STAFF_EMAILS` replaces it) **and** whose address was proven at sign-in (an emailed code or a provider's verified email). Typing the address is not enough. An account made before this existed becomes a team account the next time it signs in.
- To turn billing on: sign in to Nekko Cloud in the app with a team email, then use **Plans and billing** under the account in Settings > Sync. Everyone else never sees the switch, and its routes answer 404 to them.
- A feature the service can't run stays hidden whatever the switch says: billing needs Stripe keys on the service.

## Prices, trial, offers and referrals

**No price, code or term is kept in this repository.** They are decided and held outside it:

- **Prices** are Stripe prices. The Cloud API reads the monthly and the yearly price from Stripe at runtime (their ids are the Fly secrets `STRIPE_PRICE_PRO` and `STRIPE_PRICE_PRO_YEARLY`); the pricing page and the app show what Stripe answers, and show "Coming soon" when the API has no price.
- **Offer codes** are Stripe Promotion Codes. A code is honoured when Stripe says it exists, is active, has not expired, has redemptions left and its coupon is valid; the API keeps no list. A discount comes from the coupon behind the code. A free-trial offer is a promotion code whose metadata `trial_days` is the trial length that replaces the standard one.
- **Trial length and referral terms** are server settings (environment or Fly secrets), with neutral defaults (no trial, referrals off): `NEKKO_BILLING_TRIAL_DAYS`, `NEKKO_REFERRALS_ENABLED`, `NEKKO_REFERRAL_TRIAL_DAYS`, `NEKKO_REFERRAL_CREDIT_MONTHS`, `NEKKO_REFERRAL_CAP_PER_YEAR`, and `NEKKO_LINK_BASE` for the link shown in Invite friends.
- The seller shown on invoices is set in the Stripe account.
- The values themselves live in a private offers file that is passed to the setup script (see Setting up Stripe); nothing in the repo, its tests or its docs states them.

How checkout uses them:

- Checkout starts the configured trial (none when it is 0), once per customer: a customer who had a subscription before starts without one, whatever the code. A code carried from a link or typed in the app is checked against Stripe. A discounting code is pre-applied as the promotion code (Stripe does not allow a code box together with a pre-applied discount, so that checkout has no code box); every other checkout keeps `allow_promotion_codes`. A trial code lengthens the trial when longer than the standard one. An unknown, inactive, expired or used-up code never blocks checkout: it is ignored and `codeStatus` says why. The code is kept on the subscription (`offer_code` metadata) for reporting.
- `GET /v1/offers/<code>` (anonymous, same gate as the plans) answers what a code is worth in words made from Stripe's data, or 404 `{valid: false}`. The link page and the pricing page show only that text.

## Discount links

- `nekkoagent.com/go/<code>` is one static page. It asks the Cloud API whether the code is valid; for a valid offer, or a friend's invite link (`/go/r-<code>`, see Referrals), it saves the code in **this browser's local storage for 30 days** and shows what the API says it gives, with buttons for Download, Open Nekko Agent (`nekko-agent://offer?code=<code>`) and See pricing. An unknown, inactive, expired or malformed code (or an API that cannot be reached, or billing that is off) is not saved, and the page says the link is not active and points at the ordinary download and pricing.
- The pricing page shows the saved offer, in the API's words, with **Forget this code**. Nothing is shown for a code that no longer works.
- The desktop and web app keep the code the same way: the deep link saves it (a toast confirms), and **Upgrade** in Settings > Sync shows "Offer ... applies at checkout" with Remove, or **Have a code?** to type one. The code is sent only with the checkout request; the Cloud API decides what it is worth. A code it does not honour is dropped and checkout is the standard one.
- Privacy: the code is saved only because the visitor opened the link, stays on their device, and is never sent to analytics (`/go/<code>` is reported as `/go`, also for referrers). `/go/` is `noindex` and disallowed in robots.txt. The privacy policy says so.

## Referrals

- Switched on by `NEKKO_REFERRALS_ENABLED`. Every paying account (Pro or Enterprise) then has a personal code (`r-` and eight letters or digits, made on first use) and link. Settings > Sync shows it under **Invite friends** with Copy link, how many friends joined and how many credits were earned this year.
- A friend who opens the link gets their code saved (like any discount link) and, once signed in, the app attributes the account to the inviter (`PUT /v1/referrals/attribution`; checkout does it again if the app did not). The first inviter stays; nobody can invite themselves (also a database check); an account that already pays, or paid before, is not attributed, and two accounts cannot have invited each other.
- The friend's checkout starts with the referral trial setting. The inviter gets credit worth the configured number of months of the monthly Pro price (read from Stripe) as a negative Stripe customer balance, applied to their next invoices, on the friend's **first paid invoice** (`invoice.paid` with an amount above zero, so a free trial does not count). A referrer can earn at most the configured number of credits in any 365 days; an invite past the cap earns nothing and is not retried later.
- Idempotent: one `referral_credits` row per referred account claims the invoice (a repeated or later event finds it), and the Stripe call carries an idempotency key. If Stripe fails the webhook answers 500, the row stays `pending` and Stripe's retry finishes it. A referrer with no Stripe customer (a plan set by hand) is skipped.
- Everything is behind the billing switch.
- Not covered: refunds or chargebacks do not claw a credit back; one person making many accounts is limited only by the cap and by Stripe collecting a card for every trial.

## Paying

- **Pro** is bought through Stripe Checkout (a Stripe-hosted page in the browser). Promotion codes are accepted (or one is pre-applied, see above). Checkout takes `plan`, an optional `interval` (`month` by default, or `year`) and an optional `code`. One subscription per account: an account already on Pro or Enterprise is sent to manage it instead.
- **Enterprise** (stored as the plan `team`; called Team until 2026-11-22) is "talk to us" (hello@nekkoagent.com) until seats can be given to an organization's members. An Enterprise plan is still set by hand.
- **Manage billing** opens Stripe's Customer Portal: card, invoices, cancel. A plan set by hand has nothing to manage there.
- After paying, the browser lands on a short "You're all set" page; the app shows the new plan on its next refresh.
- The plan follows Stripe, not the event that announced it: every subscription event makes the service ask Stripe what the customer pays for now. A failed card keeps the plan while Stripe retries (past due); when Stripe gives up, the account drops to Free. Data is not deleted on a downgrade: reading, revoking and deleting synced data never depend on the plan.
- Deleting the account deletes the Stripe customer first, which cancels the subscription at once. If Stripe can't be reached, nothing is deleted and the app can try again.

## Setting up Stripe

`node scripts/stripe-setup.mjs --offers <path>` (a dry run unless `--apply` is added) creates the Stripe objects from a **private offers file** given at run time; `--help` prints the file's schema. It creates the product `nekko-cloud-pro`, the monthly and yearly prices (lookup keys `nekko_pro_monthly` and `nekko_pro_yearly`), and for each offer a coupon `nekko-<code>` and a promotion code (inactive where the file says inactive; a trial offer gets a marker coupon and `trial_days` metadata). It is idempotent (fixed ids and lookup keys), reads `STRIPE_SECRET_KEY` from the environment only (inject it with `hypergate run`), and never edits what Stripe already holds: a price or coupon that disagrees with the file is reported and the script exits 2. `--apply` creates what is missing and prints the `fly secrets set` line with the price ids and the trial and referral settings. The webhook endpoint (add `invoice.paid` to the events), the Customer Portal and tax settings stay manual in the dashboard.

## Privacy and security

- Stripe holds the card; the service stores only the Stripe customer id. Stripe sees the account's email and id.
- Webhooks are accepted only with a valid Stripe signature from the last five minutes.
- Turning a switch is logged with the feature and state, and the switching account is recorded on the switch.

## Simulated billing provider (Floop #4583)

When `NEKKO_BILLING_PROVIDER=simulated` is set, a `SimulatedBillingProvider` replaces Stripe entirely. The service refuses to start when it is set together with a live Stripe key. The routes, objects and lifecycle events are shaped like Stripe's model so that task J can swap in a real `StripeProvider` mechanically. Decision: [0152](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0152-simulated-billing-provider-and-card-free-trial.md).

### Card-free trial

`POST /v1/billing/trial` starts a Pro trial with no payment method required (Stripe equivalent: `payment_method_collection=if_required`, `trial_settings.end_behavior.missing_payment_method=cancel`). One trial per verified email address (SHA-256 hash in `trial_email_hashes`; deleting and re-signing up does not grant another). An account already on Pro or with an active subscription gets 409. The trial interval (`month` or `year`) is set at start and governs the first invoice when it converts.

**Early-card bonus**: adding a payment method during the trialing period extends the trial end by `NEKKO_BILLING_EARLY_CARD_BONUS_DAYS` days (at most once per subscription; stored in `early_card_bonus_granted`).

### One-step start

The main way to start is one request that carries the interval and a payment method: `POST /v1/billing/trial` with `interval` (`month` or `year`) and an optional `method` (a named test method, wallets included). With a method, the trial and the method are created in one database transaction, so a failure leaves neither behind: no trial without its method and no method without its trial.

#### Request fields

| Field | Type | Required | Description |
|---|---|---|---|
| `interval` | `"month"` or `"year"` | yes | Billing interval for the subscription. |
| `ageConfirmed` | `true` | yes | 18+ confirmation. |
| `method` | string | no | Named test method id (see [Simulated payment methods](#simulated-payment-methods)). Omit for a card-free start. |
| `buyerCountry` | string | no | ISO 3166-1 alpha-2 billing country declared by the buyer in the UI. Must be a known code (e.g. `"DE"`, `"US"`); case-insensitive and leading/trailing space is trimmed. Required if no country is on file and no method carries a country. |
| `withdrawalWaiver` | `true` | no | Statutory withdrawal-right waiver. Required for non-company buyers in EU/EEA/GB. The UI reads `requiresWithdrawalWaiver` from `GET /v1/billing/account` to know when to show the checkbox. |
| `termsVersion` | string | no | Version token for the terms the buyer accepted (stored; not validated by the server). |
| `code` | string | no | Offer or referral code. Unknown or malformed codes produce `codeStatus: "unknown"` and do not block the trial. |

**Country signals (none outranks another for the consumer rules):**
1. The payment method's card country (`TEST_METHODS[id].country`, set in code; `card.country` on a Stripe PaymentMethod). A client cannot supply it.
2. `buyerCountry` in the request.
3. An `address_country` already on file from `PUT /v1/billing/details`.

If there is no signal at all, the request is refused with 422 `billing-country-required` before anything is written. The country and waiver checks run before the email-hash insert, so a refusal never uses up the one trial per verified email. Clients built before this change send no country and get this 422 until they are updated.

**The waiver is asked when any signal is in the EU/EEA/UK and the buyer is not a company.** Where a card was issued is not where a consumer lives, so a buyer who declares Germany and pays with a US card is asked, and so is a buyer who declares the US and pays with a German card. The list is the 27 EU member states, Iceland, Liechtenstein, Norway and the United Kingdom. The server owns it (`EEA_AND_UK` in `tax.ts`); the website and the desktop app keep a copy for showing the checkbox, and a test in each fails if a copy drifts. A client that omits the country or lies cannot lower the outcome: the card and the account still count.

**One country is stored** in `sim_billing_details.address_country`, for tax, display prices and the withdrawal right. A country in the region wins so the consumer rules keep applying after the start: the one on file (kept), then the declared one, then the method's. With none in the region, the one on file is kept, else the declared one, else the method's. A buyer who already has a country on file does not need to send `buyerCountry`.

**What the simulated provider can and cannot know.** It knows the declared country, the fixture country of a named test method, and the country on file. It cannot know the buyer's real location, the issuing country of a real card, or an IP address. It does not model the two pieces of evidence the EU VAT place of supply asks for. **What the real Stripe provider must do** (task J): collect the billing country with the payment method (the Payment Element with `billing_details.address.country`, or the address element) before the Subscription is created, read `card.country` from the confirmed SetupIntent method, and apply the waiver when any of the two or the account's country is in the region. For tax it needs two non-conflicting pieces of evidence (for example billing country and card country) and must fall back to asking the buyer when they conflict. A buyer with no method (card-free start) is still asked for the country in the step.

**Price before the trial.** `GET /v1/billing/plans?country=XX` (signed in or out) adds `country`, `display` (the tax-inclusive prices for that country, with the tax label) and `requiresWithdrawalWaiver`, and stores nothing. A first-time buyer has no country on file, so `display` on the account is null until the trial starts; clients call this once the buyer picks a country and show those prices and the terms line before the pay button. An unknown or malformed country adds nothing. The Stripe provider must answer the same from its own tax calculation.

#### Response (201)

| Field | Type | Description |
|---|---|---|
| `trialEndsAt` | ISO date-time string | When the trial ends (includes early-card bonus when a method was provided). |
| `interval` | `"month"` or `"year"` | The interval chosen at start. |
| `trialDays` | number | Total trial days granted (base + bonus, or offer days when larger). |
| `bonusDaysGranted` | number | How many early-card bonus days were included (`0` without a method). |
| `paymentMethod` | object or `null` | `{ brand, last4, expMonth, expYear, wallet }` when a method was provided. |
| `codeStatus` | `"applied"` or `"unknown"` | Present only when `code` was sent. `"applied"` means the offer extended the trial; `"unknown"` means the code was not recognised but the trial still started. |

#### Error responses

| Status | Error code | Condition |
|---|---|---|
| 400 | `bad-country-code` | `buyerCountry` is present but is not a valid ISO 3166-1 alpha-2 code (wrong length, unknown code, non-string, etc.). |
| 400 | `bad-test-method` | `method` is present but is not a known test method id. |
| 403 | `email-not-verified` | The caller's email address has not been verified. |
| 409 | `already-subscribed` | The caller is already on Pro or has an active subscription. |
| 409 | `trial-already-used` | This email address has already been used for a trial. |
| 402 | `payment-method-declined` | The named method is a declining fixture. Nothing is created; the trial per email is not consumed. |
| 422 | `age-confirmation-required` | `ageConfirmed: true` was not sent. |
| 422 | `billing-country-required` | No country could be determined (no method country, no `buyerCountry`, no country on file). Trial is not consumed. |
| 422 | `withdrawal-waiver-required` | The effective country is in the EU/EEA/GB, the buyer is not a registered company, and `withdrawalWaiver: true` was not sent. Trial is not consumed. |

**Check order** (each check that fires returns immediately; nothing is written until all checks pass and the method is not declining):
1. `interval` present and valid
2. `bad-test-method` check
3. `already-subscribed` / `already-active` check
4. `age-confirmation-required` check
5. `email-not-verified` check
6. Country resolution (`billing-country-required` when no country at all)
7. `withdrawal-waiver-required` check
8. `trial-already-used` check (email-hash insert)
9. `payment-method-declined` check
10. Transaction: insert subscription, save method, save country, update plan

Decision: [0163](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0163-country-required-and-method-country-at-trial-start.md).

- **Length**: the base trial days plus the early-card bonus, granted at once (`early_card_bonus_granted` is set, so adding a method later grants nothing more). The answered `trialEndsAt` and `trialDays` already include the bonus, and `bonusDaysGranted` says how much it was. With an offer code that provides more days, `trialDays` is the max of the two. Without a method the answer is the card-free trial of the base length, and the bonus stays on offer for adding a method during the trial.
- **Declined at start**: a declining method is a failed setup, as a failed SetupIntent is. The answer is 402 `payment-method-declined`, nothing is created and the one trial per email is not used up, so the buyer can pick another method. (Adding a declining method to a trial that already exists still attaches it and fails at the first charge, so `past_due` can be rehearsed.)
- **Unknown method**: 400 `bad-test-method`, nothing is created.
- **Lifecycle events**: `trial_started` (with the final end date, `hasPaymentMethod` and the method) then `payment_method_added` (with `bonusDaysGranted`), the same two events the two separate calls would send.
- **What clients read** from `GET /v1/billing/account` (and, signed out, `GET /v1/billing/plans`): `trialDays` (without a method), `trialDaysWithMethod` (the base days plus the bonus) and `wallets`. Clients show these numbers and never hard-code a trial length.

Stripe mapping for task J: confirm a SetupIntent first (the Express Checkout Element for wallets, the Payment Element for a card); a failed SetupIntent is the 402 above and creates no subscription. On success create the Subscription with `trial_period_days` set to the base days plus the bonus, `default_payment_method` from the SetupIntent, and `payment_method_collection=if_required` otherwise. The wallet is `payment_method.card.wallet.type`. Unverified: that Stripe's `trial_end` and the first invoice line up with the date the API answers when the bonus is folded into `trial_period_days`.

### Simulated payment methods

The simulated provider **never accepts real card numbers**. Only named test methods are valid:

| Method id | Brand | Last 4 | Wallet | Card country | Behaviour |
|---|---|---|---|---|---|
| `visa-success` | Visa | 4242 | | | Succeeds |
| `visa-declines` | Visa | 0002 | | | Declines |
| `mastercard-success` | Mastercard | 4444 | | | Succeeds |
| `amex-success` | Amex | 8431 | | | Succeeds |
| `apple-pay-success` | Visa | 1881 | `apple_pay` | | Succeeds |
| `apple-pay-declines` | Visa | 1882 | `apple_pay` | | Declines |
| `google-pay-success` | Mastercard | 5511 | `google_pay` | | Succeeds |
| `google-pay-declines` | Mastercard | 5512 | `google_pay` | | Declines |
| `visa-de` | Visa | 4911 | | `DE` | Succeeds; triggers EU waiver check |
| `mastercard-gb` | Mastercard | 4815 | | `GB` | Succeeds; triggers UK waiver check |

Any other value returns 400 `bad-test-method`. This enforces decision #4034.

`visa-de` and `mastercard-gb` carry a `country` field in their `TEST_METHODS` definition. The simulated provider reads this as the method's card billing country (mirroring `card.country` from a Stripe PaymentMethod). This is a code-time fixture only; a client cannot supply a method country through the request body.

A wallet method stands for a card inside a wallet. It carries `wallet` (`apple_pay` or `google_pay`, Stripe's `card.wallet.type` values) beside the card brand and last four, and that is what makes everything name it correctly: the payment method in `GET /v1/billing/account` (`paymentMethod.wallet`), the receipt ("Paid with Apple Pay (Visa) ending 1881"), and the lifecycle emails ("Apple Pay (Visa ending in 1881) will be charged ..."). A card typed in has `wallet: null`.

### Wallets the provider can take

`GET /v1/billing/account` and `GET /v1/billing/plans` answer `wallets`, the wallets the provider can take, so clients show only those. The simulated provider answers `["apple_pay", "google_pay"]`. A client still shows a wallet only where the device can use it (see the one-step start in [Nekko account](nekko-account.md)).

What the real provider must map (task J): the Express Checkout Element with a SetupIntent covers Apple Pay, Google Pay and Link, so `wallets` follows what the account has enabled. Samsung Pay on Stripe exists only in hosted Checkout for Asia Pacific accounts ([Stripe wallets](https://docs.stripe.com/payments/wallets)), so Samsung phones elsewhere use Google Pay or a card. Whether to offer Link, or a hosted Checkout path for Samsung Pay, is a decision for task J and not made here. Apple Pay also needs the website domain registered with Stripe and Apple, and Google Pay needs production access: both are real-account work and unverified.

### In-app routes

| Route | Purpose | Stripe mapping |
|---|---|---|
| `GET /v1/billing/account` | Full account state including trial end, PM, details, upcoming invoice, waiver flag, tax-inclusive display prices, withdrawal window | Subscription + Customer + upcoming Invoice |
| `POST /v1/billing/trial` | Start a trial, with or without a method (one step, see above) | SetupIntent + Create Subscription (`trial_period_days`, `payment_method_collection=if_required`) |
| `POST /v1/billing/payment-method` | Add a named test method | SetupIntent + PaymentMethod.attach |
| `DELETE /v1/billing/payment-method` | Remove it | PaymentMethod.detach |
| `PUT /v1/billing/details` | Save invoice name, address, tax ID | Customer.update |
| `POST /v1/billing/change/preview` | Preview a month/year interval change. An immediate yearly upgrade returns `immediateChargeMinor` including applicable tax, using the same proration and tax rules as the invoice. | Upcoming invoice |
| `POST /v1/billing/change` | Apply it | Subscription.update |
| `POST /v1/billing/cancel` | Set cancel at period end | Subscription.update (cancel_at_period_end) |
| `POST /v1/billing/resume` | Clear cancel at period end | Subscription.update |
| `GET /v1/billing/invoices` | List paid invoices | Invoice.list |
| `GET /v1/billing/invoices/:id` | Full invoice with line items | Invoice.retrieve |
| `POST /v1/billing/invoices/:id/link` | Issue 10-min download token | (no Stripe equivalent) |
| `GET /v1/billing/invoices/:id/link` | Alias for the POST above (desktop UI uses GET) | (no Stripe equivalent) |
| `GET /v1/billing/invoices/:id/download` | Serve HTML or PDF via token or Bearer session | (no Stripe equivalent) |
| `POST /v1/billing/checkout` | Compat shim: returns `{mode:"simulated", trialRoute:"/v1/billing/trial"}` | Checkout.Session.create |
| `POST /v1/billing/portal` | Returns 409 `not-available-in-simulated-mode` (Stripe provider opens the Customer Portal) | BillingPortal.Session.create |
| `POST /v1/billing/withdraw` | Statutory 14-day right of withdrawal (Directive (EU) 2023/2673); EU/EEA/GB non-company buyers only within 14 days; fires `contract_withdrawn` lifecycle event | (no Stripe equivalent; manual refund via dashboard) |

### Private catalog

Amounts, trial lengths and offer codes stay out of the repo. Set `NEKKO_BILLING_SIM_CATALOG` to a path of a private JSON file (see `SimCatalog` interface). Without it, placeholder amounts (100/1000 minor units) are used so no real price is ever committed.

### Tax

`src/tax.ts` computes VAT/GST for EU 27 member states, GB, NO, CH, JP, AU, NZ, SG, KR, IN and CA. EU B2B buyers with a valid VAT number outside the seller's country pay zero (reverse charge; wording appears on the invoice). Prices in AU and GB are shown as tax-inclusive and are split on the invoice. Only territories listed in `catalog.tax.collectingIn` are charged.

**Tax-inclusive display prices (EU Price Indication Directive, Floop #4636):** `GET /v1/billing/account` now returns `display: { monthly: DisplayPrice; yearly: DisplayPrice } | null` where `DisplayPrice` is `{ amountMinor, currency, taxIncluded, taxLabel }`. This is the consumer-facing price including any applicable tax. The UI must show this in preference to the raw catalog price when it is non-null. The `taxLabel` is a human-readable string such as "incl. 20% EU VAT". Null when no billing country is set.

**VIES check (Floop #4637):** When a user saves an `eu_vat` tax ID via `PUT /v1/billing/details`, the API calls the EC VIES REST endpoint (`check-vat-number`) within a 5-second timeout. It stores `tax_id_vies_status` (`verified`/`invalid`/`pending`), `tax_id_verified_at` and `tax_id_verification_ref` on `sim_billing_details`. Reverse charge now requires `tax_id_vies_status = 'verified'`; `pending` and `invalid` apply standard VAT conservatively. VIES unavailability must never block saving. The VAT number must never appear in logs. UK VAT (`gb_vat`) is format-only: VIES is not called, `tax_id_vies_status` stays null.

### Invoices

Sequential numbers: `NL-YYYY-NNNNNN` with no gaps (allocated atomically via `invoice_counters` in a transaction). Invoices survive account deletion (`user_id ON DELETE SET NULL`). HTML (`renderInvoiceHtml`) and PDF (`renderInvoicePdf`) renderers are in `src/invoice-renderer.ts`. The PDF is Latin-1 only; when buyer name or address contains characters outside Latin-1 (codepoint > 255), the PDF prepends a notice: "some characters could not be shown in this PDF. The HTML invoice is the full legal document." The HTML invoice always renders correctly and is the legal document of record.

### Lifecycle events

Defined in `src/lifecycle-events.ts` (byte-identical across all branches): `trial_started`, `trial_ending` (a configured number of days out, once, never for a trial already set to cancel; the subject reads the days left from the event; with-card copy includes first charge date, amount and cancel URL per California ARL), `trial_converted`, `trial_expired`, `payment_method_added`, `invoice_paid`, `payment_failed`, `plan_changed`, `subscription_canceled`, `subscription_resumed`, `renewal_reminder` (see below), `contract_withdrawn` (Floop #4638; fires when a consumer exercises the statutory 14-day right of withdrawal; email confirms withdrawal date and refund amount on a durable medium per Directive (EU) 2023/2673), `account_closing`, `account_reopened`, `account_deleted`.

### Trial job

`runTrialJob(db, sink, now?)` runs hourly (and at startup). It fires `trial_ending` when the trial ends within the configured window (`trialEndingEmailDays`, once per subscription; none for a trial set to cancel), converts or expires trials that ended (a trial set to cancel ends on Free with `subscription_ended`, reason `canceled`, and is never charged), charges the first invoice on conversion, and handles `past_due` retries (up to 3 attempts).

**Renewals and endings** (added with the notices): an active subscription whose period has run out is charged again (a new invoice, `invoice_paid`, the yearly reminder flag reset), ends at once when it was set to cancel (`subscription_ended`, reason `canceled`), and goes past due with the same retries as a failed first charge when the method declines or there is none. When the retries run out the account drops to Free and `subscription_ended` (reason `payment_failed`) is raised. `payment_failed` carries the billing period and the attempt number in its idempotency key, so each attempt of each period sends its own email, and the third (last) carries `final: true` so the email says the account moves to Free instead of promising another try. `renewal_reminder`, `subscription_canceled`, `subscription_resumed` and `plan_changed` keys also carry the period or the time, so a second cycle is not skipped as a duplicate.

**Renewal reminder**: the job also fires `renewal_reminder` for annual subscriptions whose `current_period_end` falls within the configured window (`renewalReminderDays`), when `renewal_reminder_sent_at` is null (sent once per period). California ARL (Business and Professions Code 17602) requires 15-60 days notice before an automatic annual charge. The column resets on each renewal so the reminder fires once per year.

### Billing notices

`GET /v1/billing/account` answers `notices`: what the account should be told right now, so every client words it the same. Derived from the subscription state and the clock (`src/billing-notices.ts`), never stored, so the same state gives the same notices. Each has a stable `id` (the kind and the date it is about), a `severity` (`info`, `warning`, `urgent`), `text` (English, the date written out, never an amount), `date`, an `action` (`add-payment-method`, `update-payment-method`, `resume`, `view-plan`), `dismissible`, and `neutralText`, the one sentence a phone outside the United States iPhone storefront shows instead ("Your account needs attention. Manage your account at nekkoagent.com."). A client may show an amount beside a notice only where it already has display prices.

| Kind | When | Severity | Dismissible |
|---|---|---|---|
| `trial-ending`, no method | During the trial | info, warning in the last email window, urgent the last day | until urgent |
| `trial-ending`, with method | In the last week of the trial | info | yes |
| `payment-failed` | Past due; says the next retry date, or the date the account moves to Free on the last retry | urgent | no |
| `payment-retries-ended` | The subscription ended because retries ran out, for 30 days | urgent | **never** |
| `method-expiring` | The card expires within 30 days or before the next charge | warning | yes |
| `cancels-on` | Cancel at period end is set | info | yes |
| `renewal-coming` | A yearly plan renews within 30 days | info | yes |

The email is the durable legal notice. A notice is an extra and never the only place a required sentence appears.

In simulated billing, an account with an ended subscription and no live subscription returns `status: "canceled"` even after the notice expires. A new account with no subscription returns `"none"`. The desktop Plan and billing page uses the ended banner for either `"canceled"` or `"none"` with the retry-ended notice, and does not offer a second trial.

**Schedules are configuration.** `NEKKO_BILLING_NOTICE_SCHEDULE` is JSON: `{"default": {...}, "byCountry": {"GB": {...}}}` with `trialEndingEmailDays`, `trialEndingNoticeDays`, `renewalReminderDays` and `methodExpiringDays`. The billing country picks the schedule for both the notices and the reminder emails, so a region whose rules start later (the UK's DMCC Act subscription rules are expected in early 2027) is switched on by setting, with no release and no date written in code. Whether the UK needs more than one reminder, and the cooling-off wording at renewal, is for a lawyer once the rules are in force; the schedule holds one number per reminder today.

### Consumer protection fields

Stored on `sim_subscriptions` (and required from the client on the relevant routes):
- `age_confirmed_at`: 18+ confirmation timestamp. Required on every trial start (all users globally). Missing returns **422** `age-confirmation-required`.
- `withdrawal_waiver_at` and `withdrawal_waiver_terms`: statutory 14-day withdrawal right waiver. Required for non-company buyers in EU/EEA/GB countries (determined from `sim_billing_details.address_country` and `is_company`). `GET /v1/billing/account` exposes `requiresWithdrawalWaiver: boolean` so the UI can show the checkbox before the user starts a trial or changes interval. Missing waiver returns **422** `withdrawal-waiver-required` on both `POST /v1/billing/trial` and `POST /v1/billing/change`.
- `withdrawal_at` and `withdrawal_refund_minor`: set by `POST /v1/billing/withdraw` when a consumer exercises the statutory right. The 14-day window is tracked via `COALESCE(last_contract_change_at, created_at)`. `last_contract_change_at` is set on trial start and on a monthly-to-yearly upgrade so the window resets at each new contract event. `GET /v1/billing/account` exposes `withdrawal: { eligible: boolean; until: string | null } | null`; non-null only for EU/EEA/GB non-company buyers with an active/trialing subscription. Refund rule: trialing = 0; active + no waiver = full catalog price; active + waiver = pro-rata for unused days. The UI must show a clearly labelled "Withdraw from contract here" button when `withdrawal.eligible === true` (Directive (EU) 2023/2673, applies 19 June 2026).

### New env vars

`NEKKO_BILLING_PROVIDER=simulated`, `NEKKO_BILLING_SIM_CATALOG`, `NEKKO_SELLER_NAME`, `NEKKO_SELLER_COUNTRY`, `NEKKO_SELLER_CITY`, `NEKKO_SELLER_REGION`, `NEKKO_SELLER_POSTAL`, `NEKKO_SELLER_LINE1`, `NEKKO_SELLER_TAX_REGISTRATIONS` (JSON object of `{type: registrationNumber}`).

## Billing pushes to phones (planned, not built)

Status: planned. Nothing here is built, and the server sends no push to a phone today. Email stays the only legal notice: a push is an extra and never the only place a required sentence appears. The storyboards (stories 7 and 12) show the moment; the email inventory is in [Nekko Cloud lifecycle emails](nekko-cloud-emails.md).

**What is sent.** Three moments, each one push at most per notice id:

| Moment | Source | Notice kind |
| --- | --- | --- |
| A payment did not go through | `payment_failed` | `payment-failed` |
| Payment retries ran out | `subscription_ended`, reason `payment_failed` | `payment-retries-ended` |
| The trial ends tomorrow and there is no payment method | `trial_ending` notice, urgent from one day out | `trial-ending`, no method |

Nothing else is pushed: no receipt, no renewal, no cancellation, no marketing.

**Wording.** Always neutral, the same on both phones and for every moment: title "Nekko Cloud account", body "Your account needs attention. Manage your account at nekkoagent.com." (the body is `neutralText` in `billing-notices.ts`, `NEUTRAL_NOTICE_TEXT`). No price, no date, no plan name, no amount, no call to buy. Tapping it opens the phone's Account screen, which shows the notice's neutral text and a link out to https://nekkoagent.com/account.

**Store rules.** The iOS and Android apps sell nothing and show no price. On an iPhone storefront outside the United States the screen has no call to buy and no price: only the neutral sentence and the link to https://nekkoagent.com/account. Where the store allows a link out (the United States storefront) it is still a plain link to the account page, never a purchase button. Android follows the same wording. A user can turn billing pushes off in the notification settings; that never stops the email.

**What exists today.** The Cloud API's `src/push.ts` is Web Push (VAPID) for staff alerts only; it holds no phone tokens and cannot reach a phone. Phone pushes are sent by the Relay server (`apps/relay-server/src/push.ts`): APNs for iPhone (a `.p8` key through `APNS_KEY_P8`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID`, `APNS_PRODUCTION`) and FCM for Android (`FCM_SERVICE_ACCOUNT`). Both are optional there and the relay logs "push disabled" without them. A push starts only from a paired computer: its `notify` frame names a kind (`needs-you`, `finished`, `failed`, `runner`, `test`) and the relay picks a fixed, content-free body. Tokens are registered per device and per room with `register-push` and live in the relay's memory (one machine, rooms are in memory), not in the Cloud API's database.

**What is missing.**

1. A billing kind in the relay: a new kind with the fixed title and body above, and a per-phone setting so a phone can opt out.
2. A server-to-relay path. The relay has one internal route for the Cloud API (`GET /presence`, shared secret). A billing push needs a second, authenticated route (or a Cloud API owned token table) so the Cloud API can ask for a push to an account's phones. The relay today has no account-to-phone map for that, only rooms; the `/account` channel knows devices of an account, not their push tokens.
3. Phone registration against the account: today a token is registered against a computer's room, so an account with no paired computer, or with the computer off, has no registered phone. Billing pushes need the token held per account.
4. Android: no FCM token registration exists in the app (only live-connection notices), so no Android phone can receive a push at all. Needs the Firebase project, `google-services` configuration in the app, and token registration.
5. Credentials: whether the production relay has the APNs key and the FCM service account set as Fly secrets is not known from this repository (they are secrets). The iPhone also needs the push entitlement on the signed build and a registered token on a physical phone.
6. A job trigger and once-per-notice-id memory in the Cloud API (the trial job already raises the events; a push sink would sit beside the email sink and use the same keys).
7. Native screens: the neutral Account notice and the notification setting on both phones, and the phone side of the store-safe wording.

**Verification when built.** The relay takes an injected push sender, so the whole path (billing event, relay kind, per-device filtering, wording, no price in the payload, nothing sent to a phone that opted out) can be tested without a device or the store networks, with a fake sender, as the existing relay push tests do. Real delivery to a physical iPhone and an Android phone stays unverified until a signed build and real credentials exist.

## Status

- Implemented: switches, team accounts, Checkout, Portal, webhook and account deletion in the Cloud API (`apps/nekko-agent-api`, `src/features.ts`, `src/billing.ts`), with tests against a stand-in Stripe.
- Implemented (desktop and Local Web UI): under the account in Settings > Sync, **Upgrade** with the Pro price (from Stripe) on Free and **Manage billing** on a paid plan, both opening Stripe in the browser; the plan refreshes when the window comes back. Team accounts also see **Plans and billing: Off, Team only, Everyone** there (Everyone asks first). While billing is off nothing links to plans: the "See plans" buttons in Sync and Organization are gone, since nekkoagent.com/pricing doesn't exist yet; Organization's points to the Upgrade row once billing is on.
- Implemented (#3187): the sign-in walkthrough's Choose a plan step. With billing on for the account, Pro there opens the same Stripe Checkout; with billing off it runs a test checkout that charges nothing and changes no plan ([the walkthrough](nekko-cloud-sign-in-walkthrough.md)).
- Implemented (#3192): a pricing page on nekkoagent.com (still noindex, not linked from nav or sitemap) that renders tiers and the full comparison from `packages/shared/src/plan-catalog.json` via the build. Pro's price comes from the billing API at runtime; until billing is on the page shows "Coming soon" for Pro under the not-yet banner.
- Sharing artifacts and designs by link (#4741) is a Pro and Enterprise perk, listed as `soon` in the catalog: a fourth Pro point ("Share artifacts and designs by link (soon)"), a comparison row in the Nekko Cloud group, and a mention in the app's plan line, the sign-in waitlist copy, the account page and the trial email ("once it ships"). Nothing says it works today; the share client is Floop #4739. Drop the `soon` flag and the "(soon)" and "once it ships" wording when it ships. The no-JS fallback in `apps/website/pricing.html` is checked against the catalog by `scripts/pricing-fallback.test.mjs`. Phones have no perk list.
- Zero-data-retention (ZDR) mode is not built, so the catalog lists it as `soon` and no plan is described as including it. Plan copy does not headline end-to-end encrypted sync until the outside cryptography review in `docs/SYNC-ENCRYPTION.md` is done.
- Implemented: checkout with a configurable trial, a yearly interval and a pre-applied Stripe promotion code; offer lookup for the link and pricing pages.
- Implemented: `/go/<code>` and the saved offer on the pricing page; the app saves the code from `nekko-agent://offer` or a typed code and sends it with checkout (`cloud:billingCheckout` takes the code and interval).
- Implemented: referral codes and links, attribution, credit on the first paid invoice with the cap, and Invite friends in Settings > Sync (migration 0023).
- Implemented: `scripts/stripe-setup.mjs`, tested against a stand-in Stripe. Never run against a real account yet.
- Implemented (Floop #4583): simulated billing provider, card-free trial, in-app invoices with HTML+PDF, tax with reverse charge, age confirmation, EU/EEA/GB withdrawal waiver (migration 0025, `src/simulated-billing.ts`, `src/billing-provider.ts`, `src/tax.ts`, `src/invoice-renderer.ts`, `src/lifecycle-events.ts`).
- Planned: a docs page at launch; phones (billing pushes: see "Billing pushes to phones" above); Enterprise seats per organization; real Stripe integration (task J, wires `StripeProvider` for every route).
- Not done, needs Philip: a Stripe account, then `scripts/stripe-setup.mjs --offers <private file> --apply`, the webhook endpoint (with `invoice.paid`), and the Fly secrets it prints.
- Unfinished / release blockers: PDF renderer does not support CJK characters (HTML invoice does); task J maps every simulated route to its Stripe equivalent.
- Consumer protection fields to validate in the UI before accepting: `ageConfirmed: true` on every trial start; `withdrawalWaiver: true` on trial start and plan change for EU/EEA/GB non-company buyers. Annual renewal reminder event will be added in task I.
- Implemented (Nekko Cloud one-step trial): wallet test methods, `wallets`, `trialDays` and `trialDaysWithMethod` on the account and plans answers, and the one-step start on `POST /v1/billing/trial`, with the website step, the deep link and the desktop step described in [Nekko account](nekko-account.md#start-a-trial-in-one-step).
- Unverified (one-step trial): no real wallet, Apple Pay domain registration or Google Pay production access has been tried; the legal weight of the terms line and the trial-start email wording has not had a lawyer's review.
- Implemented (decision 0163, API): `POST /v1/billing/trial` accepts `buyerCountry`, asks the waiver when any country signal is in the EU/EEA/UK, refuses with 422 `billing-country-required` when there is none, and keeps both refusals from using up the trial. `GET /v1/billing/plans?country=XX` previews tax-inclusive prices. Offer codes (`code`) are honoured in the simulated path: looked up in the catalog, applied as the larger of the base days and the offer's, saved as `offer_code`, answered as `codeStatus`. The website and desktop steps that collect the country, and the sign-in carry-through, are in [Nekko account](nekko-account.md) once the clients land.
- For a lawyer: (1) Nekko Cloud is a digital service. For services the 14-day right is not lost by a tick box: the buyer asks for the service to start now and owes a proportionate amount if they withdraw (Consumer Rights Directive Articles 16(a) and 14(3)), not the digital-content waiver in 16(m), which the Court of Justice read strictly in C-234/25 (Sky Österreich, 9 July 2026). The server's refund rule already works that way, but the checkbox text says the buyer loses the right, which may misstate it. The wording is unchanged here. (2) Whether the pay button's label meets the "order with obligation to pay" rule (Article 8(2); C-400/22 Conny) when a method is attached at trial start.
- Unfinished (EU/UK): the real Stripe provider does not exist yet, so country evidence, the tax-inclusive preview and the waiver are simulated only.
- Implemented (Floop #4636): tax-inclusive display prices in `GET /v1/billing/account` (`display` field); desktop/Local Web UI and nekkoagent.com/account show inclusive prices with label when present.
- Implemented (Floop #4637): VIES check on `PUT /v1/billing/details` for `eu_vat` tax IDs; reverse charge now requires `tax_id_vies_status = 'verified'`; pending/unavailable never blocks saving.
- Implemented (Floop #4638): statutory withdrawal function (`POST /v1/billing/withdraw`); 14-day window tracked per subscription; "Withdraw from contract here" button in desktop/Local Web UI and nekkoagent.com/account; `contract_withdrawn` lifecycle event and durable-medium email.
- Updated (Floop #4639): subscription-terms.html and terms.html now reference the EU national ADR body directory at consumer-redress.ec.europa.eu/dispute-resolution-bodies and note that the EU ODR platform closed 20 July 2025 (Regulation (EU) 2024/3228).
- Unfinished (Floops #4636-#4639): lawyer must review the withdrawal waiver wording and refund rule (CRD Art. 14(3) and UK CCRs 2013 Reg. 36); VIES retry job for `pending` VAT IDs not yet built; ADR body opt-in list not yet registered; Stripe path for `POST /v1/billing/withdraw` is a manual dashboard operation (task J).
