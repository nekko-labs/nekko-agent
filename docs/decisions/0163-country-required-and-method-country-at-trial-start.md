---
status: accepted
date: 2026-12-08
---

# 0163. A billing country is required at trial start and the method's card country is authoritative

## Context

Decision [0159](0159-trial-starts-in-one-step-with-a-method-now-and-a-card-free-second-choice.md)
noted that a buyer whose billing country is not yet known cannot be asked for the
EU/EEA/UK statutory withdrawal waiver, and recorded that as a release blocker for
EU/UK sales.

The waiver check runs against `sim_billing_details.address_country`. That column
is set by `PUT /v1/billing/details`, but a first-time buyer who has not yet filed
any billing details has no country on file. Without a country the server cannot
know whether the waiver is needed, so it was silently skipping the check for those
buyers -- which is incorrect under Directive (EU) 2023/2673.

A second gap: when a payment method carries its own billing address country (as a
real Stripe card does via `card.country`), that country should be the authoritative
source for the waiver check even when the buyer declares a different country. The
previous spec described a `methodCountry` request body field for this, which would
let any client change the waiver outcome -- a legal check -- by sending any string.

## Options considered

1. **Require `buyerCountry` on every trial start**: always mandatory, even when a
   country is already on file. Simple, but adds friction for returning users who
   already have a country.

2. **Refuse when no country at all is resolvable, accept when one source suffices**:
   return 422 `billing-country-required` only when no country comes from the method,
   the request, or the existing billing details. A buyer with an existing country
   needs no change. The UI can pre-populate `buyerCountry` for buyers who have a
   country via billing details but are starting a fresh trial.

3. **Keep `methodCountry` as a request body field**: allows simulating the scenario
   where a card's country triggers the waiver. But it means a client can influence
   a legal check by sending any value, with no authentication that the value comes
   from a real payment method.

## Decision

Option 2 for the country requirement; replace option 3's approach for method country.

**Country requirement**: `POST /v1/billing/trial` returns 422 `billing-country-required`
when the effective country is null (no method country, no `buyerCountry` in the
request, no existing country on file). The check runs before the email-hash insert
so a missing country never consumes the one trial per email address.

**Method country**: each test method definition in `TEST_METHODS` carries an
optional `country` field set at code time. The simulated provider reads
`TEST_METHODS[methodId].country` instead of accepting `methodCountry` from the
request body. No client can supply a method country through the API; only two new
test fixtures -- `visa-de` (DE) and `mastercard-gb` (GB) -- carry a country, to
cover the scenario where the card's billing country triggers the waiver. This
mirrors the real Stripe path where `card.country` on a confirmed PaymentMethod is
the authoritative source, not anything the client sends.

**Signals, not a priority**: the server has up to three signals about where the buyer
lives: the method's card country (`TEST_METHODS[id].country`; `card.country` in Stripe),
the declared `buyerCountry`, and a country already on file. Where a card was issued is
not where a consumer lives, so none of them outranks another for the consumer rules. The
withdrawal waiver is required when ANY signal is in the EU/EEA/UK list and the buyer is
not a company. A buyer who declares Germany and pays with a US card is asked; a buyer who
declares the US and pays with a German card is asked.

**One stored country**: tax, display prices and the withdrawal right read one country,
`sim_billing_details.address_country`. A country in the region wins so the consumer rules
keep applying after the trial starts: the one on file (kept, never overwritten), then the
declared one, then the method's. With no signal in the region, the one on file is kept,
else the declared one, else the method's. A country on file outside the region is replaced
by a declared or card country inside it. The real provider needs two non-conflicting pieces
of evidence for the EU VAT place of supply (for example billing country and the card's
issuing country); the simulated provider records one country and does not model that.

**ISO 3166-1 alpha-2 validation**: `buyerCountry` is validated against
`VALID_COUNTRY_CODES` in `tax.ts` (249 entries). A string that is the right length
but is not a known code (e.g. `"ZZ"`) returns 400. A display name like `"Germany"`
returns 400. A lowercase or padded code like `"de"` or `" DE "` is accepted after
normalisation. A non-string returns 400.

## Consequences

- First-time buyers must supply `buyerCountry` unless they already have a country
  on file. The UI shows a country selector on the trial-start screen whenever
  `GET /v1/billing/account` returns no billing country (i.e. `display: null` or
  `billingDetails.addressCountry` is absent).
- The `methodCountry` field is removed from the trial request body. Existing clients
  that sent it will find the field ignored (the spec never documented it as accepted
  by the real Stripe path; it was always simulated-only).
- Two new test method ids (`visa-de`, `mastercard-gb`) are added. Test suites use
  these to cover the waiver-via-card-country path.
- `normalizeCode` from `offers.ts` is reused for offer-code format validation;
  no local copy of the pattern is kept in `simulated-billing.ts`.
- If 422 `billing-country-required` turns out to be too aggressive (e.g. it fires
  for server-side flows that never had a UI), the fix is to pass the country from
  the server context, not to drop the check.
- `GET /v1/billing/plans?country=XX` answers the tax-inclusive display prices and
  `requiresWithdrawalWaiver` for a country, read-only and storing nothing, so a first-time
  buyer sees the price including tax for the chosen country before the pay button.
- Clients built before this change send no country and now get 422 `billing-country-required`
  until they are updated. Land this before the clients and release them together.
- For a lawyer: see the "For a lawyer" list in the spec. The waiver wording is not changed here.
