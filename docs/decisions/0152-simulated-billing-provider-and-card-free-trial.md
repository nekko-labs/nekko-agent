---
status: accepted
date: 2026-12-07
---

# 0152. Add a simulated billing provider and card-free trial for Nekko Cloud launch

## Context

Nekko Cloud needs to ship paid plans at launch. A real Stripe account does not exist yet.
Every real user flow (trial start, plan change, cancel, invoice download) must work end to
end before Stripe is wired up, so that:

1. The team can verify the full purchase funnel without touching real money.
2. Task J can swap in a real Stripe integration with purely mechanical route-for-route
   substitution rather than a rethink.
3. No real card is ever typed into a form that charges nothing (decision #4034).

The existing `StripeProvider` wraps `src/billing.ts`. The simulated provider needs the same
external contract (same route shapes, same `BillingAccount` object, same lifecycle events)
but must be entirely in-process with no outbound calls.

## Options considered

1. **Mock Stripe in tests only, no simulated routes**: Leaves the UI team unable to exercise
   the billing UI end to end. No way to give external testers access.

2. **Simulated provider behind `NEKKO_BILLING_PROVIDER=simulated`** (chosen): Full
   in-process implementation backed by its own tables (`sim_subscriptions`, etc.) that
   mirrors Stripe's object model. The UI code and the app see identical API shapes in both
   modes; the only difference visible from outside is `mode: "simulated"` in the account
   response and a test banner on invoices.

3. **Stripe test-mode keys**: Requires a real Stripe account and means real network calls in
   CI and local dev. Cards would be Stripe test numbers, not named test methods. Decided
   against because the account does not exist and the form would still accept arbitrary
   card-shaped strings (against #4034).

## Decision

Implement a `BillingProvider` interface (`src/billing-provider.ts`) with two concrete
classes: `StripeProvider` (wraps the existing `Stripe` class) and
`SimulatedBillingProvider` (`src/simulated-billing.ts`). The active provider is selected
at startup by `NEKKO_BILLING_PROVIDER=simulated`; without it the existing Stripe path is
used.

The simulated provider:
- Stores subscriptions, payment methods, billing details and invoices in its own tables
  (migration 0025, reserved slot).
- Accepts only named test methods (`visa-success`, `visa-declines`, `mastercard-success`,
  `amex-success`). Real card numbers are rejected with 400 `bad-test-method`.
- Issues card-free trials (one per verified email, enforced by SHA-256 hash).
- Grants an early-card bonus when a payment method is added during trialing.
- Allocates sequential invoice numbers (`NL-YYYY-NNNNNN`) with no gaps in a transaction.
- Keeps invoices when an account is deleted (`user_id ON DELETE SET NULL`).
- Renders invoices as UTF-8 HTML and minimal hand-written Latin-1 PDF (no extra deps;
  CJK is a known limitation documented as unfinished work).
- Computes VAT/GST for EU 27 + GB + NO + CH + JP + AU + NZ + SG + KR + IN + CA with
  EU B2B reverse charge.
- Requires 18+ age confirmation (`ageConfirmed: true`) on every trial start.
- Requires a statutory withdrawal waiver (`withdrawalWaiver: true`) for non-company buyers
  in EU/EEA/GB territories; exposes `requiresWithdrawalWaiver` in `GET /v1/billing/account`
  so the UI can show the checkbox ahead of time.
- Fires lifecycle events matching the same event kinds used by Stripe webhooks so
  downstream consumers (email, analytics) need no branching.
- Runs an hourly trial job (`runTrialJob`) with an injectable clock for testing.

Private pricing (amounts, offer codes, trial lengths) stays out of the repo. The catalog
is loaded from an optional private JSON file at `NEKKO_BILLING_SIM_CATALOG`; without it
placeholder values (100/1000 minor units) are used.

## Consequences

**Easier:**
- The UI team can exercise the full billing funnel against a local or staging API with no
  Stripe account.
- Task J maps each simulated route to its Stripe equivalent mechanically (Stripe mapping
  comments are in every route).
- Tests run in-process with PGlite; no Stripe network mocks needed.

**Harder:**
- Two code paths to maintain until task J ships and the simulated provider is retired (or
  kept for testing).
- PDF invoices do not render CJK characters; HTML does. If a buyer's name or company
  contains CJK the PDF will silently drop the characters. This is acceptable before launch
  because CJK billing addresses are rare in the initial markets.

**Follow-up work:**
- Task J: wire `StripeProvider` for every route listed in the spec.
- Task I: add annual renewal reminder lifecycle event.
- After task J ships: decide whether to keep the simulated provider for CI or retire it.
