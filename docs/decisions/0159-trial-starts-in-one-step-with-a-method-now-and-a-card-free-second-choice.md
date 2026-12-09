---
status: accepted
date: 2026-12-07
---

# 0159. The Nekko Cloud trial starts in one step: a method now, a card-free start as the second choice

## Context

The card-free trial of [0152](0152-simulated-billing-provider-and-card-free-trial.md)
made starting easy but left adding a method for later, with a bonus for doing it
early. The ask is that signing up and setting up payment is one tap on a phone or a
Mac, with the interval chosen at the same time.

## Decision

1. **One request.** `POST /v1/billing/trial` takes the interval and an optional
   method. With a method, the trial and the method are made in one transaction and
   the early-card bonus is applied at once. The trial length with a method is the
   base days plus the bonus, and the API answers both lengths so no client states
   a number of its own.
2. **A method now is the main path; card-free stays as a quiet second choice.** Card-free
   is not removed: it is the lower-friction option for people who will not add a
   method yet, and 0152 stands. It is not the default button.
3. **A declining method at start fails the setup.** The answer is 402, nothing is
   created and the one trial per email is kept. This matches a failed SetupIntent.
   Adding a declining method to an existing trial still attaches it and fails at
   the first charge, so `past_due` can be rehearsed.
4. **Wallets are a browser feature.** The API lists the wallets the provider can
   take; each client shows those that its device can use. The desktop app and the
   Local Web UI cannot hold a wallet, so they open the website step instead of
   faking one.
5. **No Samsung Pay, no Link yet.** Whether to offer them is task J's decision with
   the real provider (Samsung Pay on Stripe is hosted Checkout in Asia Pacific only).

## Consequences

- A buyer whose billing country is not yet known is not asked for the EU/UK
  withdrawal waiver, because the country is stored with the billing details. A real
  provider collects the country with the wallet or card; until then this is a
  release blocker for EU/UK sales, recorded in the plans and billing spec.
- Clients carry the same wording; the desktop copy is tested against the website's.
