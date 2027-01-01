---
title: "Nekko account: surfaces, states and account lifecycle"
area: platform
status: in-progress
---

# Nekko account

## Application origin (#5004)

Target: app.nekkoagent.com for accounts, sign-in, billing, status and Library links. The root stays public for marketing, downloads and docs. Old links keep working, including fragments. Passkeys keep the original relying party. The identity provider moves to auth.nekkoagent.com and service mail to no-reply@mail.nekkoagent.com. Dual-host compatibility is implemented first. DNS, provider verification and the canonical switch are not yet verified.

Decision: [0151](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0151-one-nekko-account-managed-in-the-app-and-on-the-web.md). Plans spec: [plans-and-billing.md](plans-and-billing.md). Data rights spec: [nekko-cloud-data-rights.md](nekko-cloud-data-rights.md).

Implementation: task F (desktop and Local Web UI), G (web account pages at nekkoagent.com/account), H (phone apps).

Designs:
- Desktop app and Local Web UI: [nekko-designs/account-and-billing-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/account-and-billing-design.html)
- Web: [nekko-designs/web-account-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/web-account-design.html)
- Phone: [nekko-designs/phone-account-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/phone-account-design.html)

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

**Updated 2026-12-25:** on the desktop and in the Local Web UI, Sync, Fleet and Storage joined plan, billing and privacy as panels of one Settings > Account page ([Account page](../desktop/account-page.md)). `GET /v1/account/profile` returns `createdAt`.

Old (before task F): Settings > Sync account, Settings > Nekko Cloud (team-only).

New: Settings > Account (plan, billing, devices, privacy, close account),
Settings > Sync (what to sync, encryption key).

## Plan states and what the UI shows

| State | Plan badge | Key UI |
|---|---|---|
| Free | "Free" (neutral) | The one-step trial start (below) |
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

## Start a trial in one step

The trial start is one step, on nekkoagent.com/account (phone first) and in
Settings > Account in the app. Tracking: privately with the Nekko Cloud launch
tasks. Decision: [0159](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0159-trial-starts-in-one-step-with-a-method-now-and-a-card-free-second-choice.md).

- **What the person sees**: a headline with the number of free days the API
  answers for starting with a payment method (never a number in the page), the
  signed-in email, **Monthly** or **Yearly** (monthly selected first; display
  prices, tax included where the API says so; the yearly saving is a percentage
  computed from the API's numbers), then payment in one tap, then a quiet
  **Start without a card** with its own, shorter length.
- **Payment in one tap**: the wallets the API offers that the device can use.
  Apple Pay where the browser says it can pay; Google Pay on Android and Chrome;
  the one native to the device is on top. Then **Use a card** (the named test cards
  while billing is simulated). While simulated, each wallet is tagged Test, and a
  wallet tap starts a named test method. Nothing real is touched.
- **Billing country**: a labelled select with every ISO country, above the
  confirmations, on the website and in the app, for every start (Start without a
  card too). It starts on a placeholder (the browser language is not where someone
  lives), is sent only in the trial request and the price preview, and never to
  analytics. A native select, so it works by keyboard and screen reader and fits at
  360px.
- **Price before the button**: once a country is chosen the step asks the API for
  that country's prices (`GET /v1/billing/plans?country=XX`, read-only) and shows the
  tax-inclusive prices in the choices and in the terms line. In the EU, EEA and UK the
  buttons stay locked until they arrive; if the lookup fails the step says so and
  offers Try again.
- **Gates**: the age confirmation, a country, and the withdrawal waiver where it
  applies, must be ticked or chosen before any payment button works. The waiver box
  shows for the EU 27, Iceland, Liechtenstein, Norway and the United Kingdom, when the
  account already has such a country, or when the server asks for it after the
  payment method's country does (422 `withdrawal-waiver-required`). The list is kept
  in the API, the website and the app; a test fails if the three drift. The server
  decides: it asks the waiver when any of the declared, card or on-file country is in
  the list ([plans and billing](plans-and-billing.md)). The waiver wording is
  unchanged and is on the lawyer list there.
- **The terms line** names the chosen interval and price, says the plan renews
  until cancelled, gives the first charge date (today plus the with-method days),
  and links the Subscription terms and Privacy policy. It changes with the choice,
  so a yearly buyer is never told it renews monthly.
- **Declined**: says so above the buttons and keeps every choice. Nothing was
  created, and the one trial is not used up.
- **Started**: the trial end date, what will be charged and when (naming the
  wallet), and that an email comes before it ends.
- **Deep link**: `https://nekkoagent.com/account?start=trial` (optionally
  `&interval=year`) opens the step once signed in, also after a Google, GitHub or
  Apple sign-in: only those two parameters are copied into the provider redirect,
  and a token that comes back in the address fragment is removed from the address bar
  at once, sent only to the sign-in call, and neither stored nor logged. For an account that already has
  a subscription or a paid plan it does nothing and the normal overview shows. The
  phone apps (which sell nothing and show no price) and the desktop link to it.
- **Desktop and Local Web UI**: the same choices and wording (shared in meaning;
  a test compares them). An Electron window or a loopback page cannot hold a
  wallet, so wallets are one button, **Continue in your browser**, which opens the
  deep link with the chosen interval. Cards work in the app.
- **Motion and states** (storyboards: [billing-storyboards-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/billing-storyboards-design.html)): short, decelerating, no bounce, `--ease-out` and `--dur-*`. Choosing monthly or yearly crossfades the terms line (200ms). The waiver row and the card list open in place (200ms, rise 4px). Pressing a payment button scales it to 0.97 (120ms), turns every button off (so a second tap cannot submit twice), and its label goes Starting (a spinner), then Started (a check), a beat (360ms) before the confirmation replaces the step. A declined payment opens its message above the buttons (200ms), brings the button back and keeps every choice, and **focus moves to the message**. The started confirmation fades in (200ms) and **focus moves to its headline** so a screen reader reads it. Reduce Motion drops the scale, the rise, the spinner's spin and the beat, and keeps the fades.
- **Width**: works at 360px, controls at least 48px tall, no horizontal scroll
  (measured in the evidence script).

Status: implemented against the simulated provider, including the country, the
waiver for the region and the price preview (decision
[0165](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0165-the-trial-step-asks-for-the-billing-country-and-prices-it-before-the-pay-button.md)).
Unverified: the screens in a real EU/UK browser, and a real Google, GitHub or Apple
sign-in (not run here). Real wallets need the Stripe provider (task J); see [plans and billing](plans-and-billing.md#wallets-the-provider-can-take).

## Billing notices in the apps

What the account should be told right now comes from the API (`notices` on `GET /v1/billing/account`, see [plans and billing](plans-and-billing.md#billing-notices)), so nekkoagent.com/account, the desktop app and the Local Web UI say the same thing. Storyboards: [billing-storyboards-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/billing-storyboards-design.html).

- **Where they show**: at the top of the plan on nekkoagent.com/account (Overview and Plan and billing) and in Settings, Account, Plan and billing. One quiet row each: a status dot, the words, the fitting action, and Dismiss where that is safe. The page's own buttons are the actions on the plan page, so they are not repeated there.
- **App-wide, one quiet place**: in the desktop app and Local Web UI an urgent notice (a payment that failed, retries that ran out, a trial ending tomorrow with no method) also shows as a band at the top of the window, the way low disk space does, with Open account. It is not shown inside Settings, where the same notice is already in the plan list. Only the most urgent one shows.
- **Dismissing**: a dismissed notice stays hidden for that visit (the page) or until the app restarts, by its id; nothing is written to the device. A new notice for a new date has a new id and shows again. "Payment failed" and "retries ran out" have no dismiss control, ever. Dismissing never hides the email.
- **How the app learns**: the engine's account read does not carry billing status, so the renderer reads the notices itself when the cloud status event says the account changed, when the window comes back, and every 10 minutes, with at least 30 seconds between reads. A 404 (billing off) shows nothing.
- **Motion**: a notice opens in place (height and fade, 200ms, rising 4px) and a dismissed one fades (160ms) before the gap closes. The region is a polite live region: it opens without taking focus. Reduce Motion keeps only the fades.
- **Shared wording**: the notice words are the API's. The button words (Add a payment method, Update payment method, Resume, View plan) are shared between the website and the app and a test compares them.

### OS notifications for urgent notices

- **What notifies**: an urgent notice of kind `payment-failed`, `payment-retries-ended` or `trial-ending` (no method, the last day), when it first appears on this device, **once per notice id** (remembered in the app settings; a new failure has a new id and tells again). Nothing else notifies: info and warning notices, a card expiring and a renewal are in the app only.
- **The words** are fixed in the app, not taken from the page: "Payment did not go through" / "Update your payment method to keep Nekko Cloud Pro. Open Settings, Account."; "Nekko Cloud Pro has ended" / "The payment could not be taken, so your account is on the Free plan. Your data is kept."; "Your trial ends tomorrow" / "Add a payment method to keep Pro, or move to the Free plan. Your data is kept." No amount.
- **Where**: in the desktop app the shell posts the native notification (the same path as chat notifications, held while something is full screen); in a browser tab (Local Web UI) the page posts a web notification once the browser has been given permission. Clicking either opens Settings, Account (`nekko-agent://settings/account`).
- **Not while you are looking**: with the window in front the band already shows it, so the notice is remembered as told and no notification pops up.
- **Setting**: Settings, Notifications, **Billing notifications** (on by default, shown while Desktop notifications is on; Desktop notifications off silences both). Turning it off never stops the emails.
- **Not a legal notice**: the email stays the durable notice (trial ending, failed payment); this is an extra and no notice is ever only here.
- **Web**: nekkoagent.com/account is not an installed app and has no service worker, so there is no Web Push for customers in this work. Adding one would need a service worker, a subscription store and the VAPID path the team dashboard uses; it is not planned.
- **Phones**: see [billing pushes on phones](plans-and-billing.md#billing-pushes-to-phones-planned-not-built) (planned, not built).

Status: implemented.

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

### iPhone (task H, 2026-12-07, PR #4286)

Implemented in `apps/ios/App/Views/Account*.swift` and `CloudSync+account management`:

- `AccountView`: Settings > Account; plan chip (Free/Trial/Pro/Enterprise); manage billing link with US vs non-US wording via `StoreKit.Storefront.current?.countryCode`; navigation to sub-screens.
- `AccountDataExportView`: calls `GET /v1/account/export`; offers the JSON file via `ShareLink`; temp file deleted on dismiss.
- `AccountProfileView`: marketing and product-update consent toggles via `GET/PUT /v1/account/profile`.
- `AccountSessionsView`: signed-in devices via `GET /v1/account/sessions`; per-device sign-out and "Sign out all others".
- `AccountClosureView`: two paths (close with 14-day grace via `POST /v1/account/closure`; delete now via `DELETE /v1/account` with email confirmation); explains what is deleted and what is kept for tax law; signs out locally after either action.
- `AccountReopenView`: shown as a sheet after sign-in when `closing: { deleteAt }` is present in `/v1/auth/me`; calls `POST /v1/account/closure/cancel` to reopen.
- `CloudSync.Account` gains `closing: AccountClosing?`; `account(_:)` parser updated.
- Settings profile row now links to `Route.account` (the new Account screen); the existing Nekko Cloud sync screen is reachable from within Account.

Unverified: visual evidence (no Mac in this environment); physical device tests.

### Android (task H, 2026-12-07, PR #4287)

Built in `nekko-cloud/android-account` (#4287). `AccountScreen`, `AccountSessionsScreen`, `AccountCloseScreen`, `AccountDeleteScreen`; account management methods in `CloudSync` (Kotlin); JVM unit tests. Visual evidence on device pending.
