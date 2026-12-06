---
title: Nekko account web pages
area: platform
status: active
---

# Nekko account web pages

Tracking: Floop #4589 (private tracker). Design: [web-account-design.html](../../nekko-designs/web-account-design.html).

The web account pages at `nekkoagent.com/account` are the billing and account management surface for Nekko Cloud. They complement the in-app experience: phone users who cannot purchase inside the iOS app manage billing here, and company buyers expect a web billing page they can share with an accountant.

The page is noindex, nofollow and not in the sitemap. It is an app page, not a marketing page.

## What "Nekko account" means

A Nekko account is the identity that signs in to Nekko Agent. Nekko Cloud is the subscription service it unlocks. The account pages do not use the name "Nekko Cloud" in their heading; they say "Your Nekko account."

## Sections

| Path or nav item | Purpose |
| --- | --- |
| Overview | Plan status, quick links, signed-in devices |
| Plan and billing | All subscription states and flows |
| Invoices | List and download |
| Billing details | Invoice name, email, company, tax ID, address |
| Data and consent | Export, email preferences, devices |
| Close account | Grace period close or immediate delete |

## Subscription states

| State | Trigger | UI |
| --- | --- | --- |
| free | No subscription | Start trial CTA with legal disclosure |
| trialing | Trial active, card on file | Days remaining, upcoming charge, cancel |
| trialing-no-card | Trial active, no card | Add card prompt, early-card bonus if available |
| active | Paid and renewing | Renewal date, next invoice, cancel or switch interval |
| active-cancels | Cancel at period end queued | Ends on date banner, Resume button |
| past-due | Payment failed | Warning banner, Update card CTA |

## Legal UX requirements

These requirements apply at trial start and plan upgrades.

- Renewal price and interval shown from the API (never hard-coded).
- Trial end behaviour: "After [N] days, [price]/month. Cancel any time before then."
- Renews until cancelled language.
- Required age-confirmation checkbox: "I confirm I am 18 or older." Sent as `ageConfirmed: true`.
- For EU, EEA and GB consumers when `requiresWithdrawalWaiver` is true: an un-ticked checkbox required before continuing: "I want Nekko Cloud Pro to start now and understand I lose my 14-day right of withdrawal." Sent as `withdrawalWaiver: true`.
- Links to /terms, /subscription-terms and /privacy visible near the action.
- Cancel is two steps with one optional reason field. No dark patterns.

## Simulated billing

When the billing provider is in `simulated` mode, every billing surface shows a "Test mode" badge. Payment method input uses a named test-token picker (visa-success, mastercard-success, amex-success, visa-declines); no card number fields appear in either mode.

## Phone and mobile layout

The page is designed for 390px width first. When users arrive via the app's Manage billing link (`?from=app`), a brief header "Manage your Nekko Cloud subscription" is shown. The sidebar nav collapses to horizontal scrollable tabs on narrow screens.

## From-app deep link

`/account?from=app` -- landing from the in-app Manage billing link.
`/account?to=close` -- navigates directly to the Close account section after sign-in (used by the Play Store deletion redirect).

## Account deletion URL (Play Store data safety)

Google Play's Data safety form requires a web URL that lets users delete their account without the app. The designated URL is:

`https://nekkoagent.com/account/delete`

This redirects to `/account?to=close`. After sign-in the Close account section is shown immediately. The user can close the account (14-day grace) or delete immediately. This satisfies Play Store policy requirements.

## Implementation

- Plain JS, no framework. Tokens from `/ds/tokens.css`.
- Shared helpers (`helpers.js`) are pure functions tested with vitest.
- Auth follows the same pattern as the existing `/console` (email OTP + OAuth providers from `/v1/auth/config`).
- API base: `https://nekko-agent-api.fly.dev` in production, `location.origin` on loopback.
- The old `/console` path redirects to `/account` via vercel.json.
- Pages are built with the existing site's npm build (`node scripts/build-docs.mjs`); no separate build step.

## Related specs

- [plans-and-billing.md](plans-and-billing.md) -- pricing, Stripe integration, offers.
- [nekko-cloud-data-rights.md](nekko-cloud-data-rights.md) -- export, erasure, closure.
- [cloud-management-console.md](cloud-management-console.md) -- the original console spec; web account section added there.
