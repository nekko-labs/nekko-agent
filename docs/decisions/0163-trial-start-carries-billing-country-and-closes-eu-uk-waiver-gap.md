---
status: accepted
date: 2026-12-08
---

# 0163. The trial-start request carries the billing country, closing the EU/UK withdrawal-waiver gap

## Context

[0159](0159-trial-starts-in-one-step-with-a-method-now-and-a-card-free-second-choice.md)
noted a release blocker: a first-time buyer has no billing country on file, so
`requiresWaiver()` returns false and the EU/EEA/UK 14-day withdrawal waiver is
never presented in the one-step flow. Sales to those countries cannot start until
this is resolved.

The same request also reached `POST /v1/billing/trial` with a `code` field that
the simulated provider silently ignored, and the `?start=trial` deep link was lost
when a visitor signed in through a Google/GitHub/Apple OAuth redirect.

## Decision

### 1. Billing country in the trial request

`POST /v1/billing/trial` now accepts two additional fields:

- `buyerCountry` (string, ISO 3166-1 alpha-2): the billing country the buyer
  declared in the trial-start UI. Required for first-time EU/EEA/UK buyers to
  unlock the waiver check.
- `methodCountry` (string, ISO 3166-1 alpha-2, simulated path only): the country
  attached to the payment method. This models the real Stripe behaviour where the
  card's billing address is authoritative and can override a declared country for
  the waiver check.

The server resolves the **effective country** in priority order:
`methodCountry` > `buyerCountry` > existing billing address country on file.

The waiver check runs against the effective country. If waiver consent is missing,
the response is 422 `withdrawal-waiver-required`. Critically, this check happens
**before** the email-hash check: a declined waiver does not consume the one trial
per email.

When `buyerCountry` is provided, the server upserts it to `sim_billing_details`
within the same transaction (using `coalesce` so an existing country is never
overwritten). This means `GET /v1/billing/account` immediately returns the correct
tax-inclusive display prices and `requiresWithdrawalWaiver` flag after the trial
starts, without requiring a separate `PUT /v1/billing/details` call.

### 2. Country selector in the trial-start UI

The website's one-step trial-start step (`apps/website/account/trial-start.js`)
gains a "Billing country" selector above the payment buttons. It is:

- Pre-filled from `countryHint()`: the region subtag of `navigator.language`
  (non-authoritative, treated as a hint).
- Required before payment buttons are enabled.
- Shows the withdrawal waiver checkbox dynamically when an EU/EEA/UK country is
  selected, in addition to the server-driven case for existing EU/EEA/UK users.

The same change is not applied to the desktop `TrialStart.tsx` because the
country is part of the billing details the user fills in separately there
(no waiver is required for a card-only flow on a returning user). The website
UI handles first-time buyers arriving cold.

The `EEA_AND_UK` set and `requiresWaiverForCountry()` helper are added to
`trial-helpers.js` to match the server's set exactly.

### 3. Offer codes in the simulated path

`POST /v1/billing/trial` now honours a `code` field in the simulated provider:

- Looks up the code in `SimCatalog.offers`.
- If found and the offer has `trialDays`, the effective trial length is
  `max(standard, offer.trialDays)`.
- The code is saved to `sim_subscriptions.offer_code`.
- The response includes `codeStatus: "applied" | "unknown"`.
- An unknown code does **not** block the trial (mirrors the Stripe path).
- The field is omitted from the response entirely when no `code` was sent.

### 4. `?start=trial` survives an OAuth sign-in

The OAuth button handler in `session.js` now carries `start=trial` and
`interval=year` from the current URL into the `redirect_to` parameter. Only
those two allow-listed values are reflected; nothing else is passed through.

`signIn()` detects an OAuth implicit-flow callback by checking for
`#access_token=...` in the URL hash. When found, it clears the hash
(to prevent re-processing) and exchanges the token for an API session directly,
calling `done(account)` without showing the email form. On exchange failure it
falls back to the regular sign-in form.

## Alternatives not taken

- Separate "collect country" step before the trial-start UI: more friction for
  non-EU buyers (the majority) to protect a minority path.
- Redirect EU/EEA/UK buyers to `PUT /v1/billing/details` first: requires knowing
  the country before it is set, which is circular.
- Requiring `buyerCountry` unconditionally: would break the existing flow for
  users who already have a billing country on file and clients that do not send
  the field.

## Unfinished / items for review

- **Lawyer review:** The sentence "Billing country" (label text) and the waiver
  sentence "I want Nekko Cloud Pro to start now and understand I lose my 14-day
  right of withdrawal." are unchanged from [0159]. No new user-facing legal copy
  was introduced.
- **Desktop app:** The desktop `TrialStart.tsx` does not yet collect the billing
  country. First-time EU/EEA/UK users signing up via desktop will not be shown
  the waiver. This remains a release blocker for EU/EEA/UK desktop sign-ups.
- **Country list completeness:** The website's country selector covers ~50
  countries. A complete ISO 3166-1 list (250+) should replace this before GA.
- **PKCE OAuth callback:** The fix handles the implicit-flow `#access_token=...`
  hash only. Supabase's PKCE flow returns `?code=...` as a query parameter;
  that path is not yet handled.
