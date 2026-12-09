---
status: accepted
date: 2026-12-08
---

# 0165. The trial step asks for the billing country and shows its price before the pay button

## Context

[0159](0159-trial-starts-in-one-step-with-a-method-now-and-a-card-free-second-choice.md)
left a release blocker: a first-time buyer has no billing country on the account, so the
EU/EEA/UK withdrawal waiver was never asked in the one-step trial. The server side is
[0163](0163-country-required-and-method-country-at-trial-start.md). This records the
client side, and the sign-in gap: `https://nekkoagent.com/account?start=trial` was lost
when a visitor signed in through Google, GitHub or Apple.

## Decision

**The step asks for the billing country** on the website and in the desktop app, for
every start, including Start without a card. It is a native select with a label (so it
works by keyboard and with a screen reader, and at 360 px wide) and the full ISO 3166-1
alpha-2 list. It starts on a placeholder: the browser language is not where someone
lives, and the country decides a legal step, so the buyer chooses it. It is sent only
in the trial request and in the price preview, never to analytics.

**The waiver box** shows when the chosen country is in the EU 27, Iceland, Liechtenstein,
Norway or the United Kingdom, or when the server already asks for it (a country on file),
or when the server answers 422 `withdrawal-waiver-required` after the card's country
asked for it. The server stays the authority. Each client keeps a copy of the list for
showing the box; a test compares the website, the desktop and the server copies, so a
drift fails the build. The waiver wording is unchanged.

**The price is shown before the pay button.** Once a country is chosen the step asks
`GET /v1/billing/plans?country=XX` (read-only, stores nothing) and shows the tax-inclusive
prices in the choices and the terms line. In the EU/EEA/UK the buttons stay locked until
that answer is in.

**`?start=trial` survives sign-in** with the implicit flow the website already uses.
Only `start=trial` and `interval=year` are copied into the provider redirect (an
allow-list). When the buyer returns with a token in the URL fragment, the fragment is
removed from the address bar before anything else happens, the token goes only to
`POST /v1/auth/session`, and it is neither stored nor logged.

## Not taken

- Pre-filling the country from the browser language: a hint the buyer may not notice.
- Moving sign-in to the PKCE flow: it is not needed for this gap, and it would store a
  verifier and the provider settings in the browser.
- A separate country step before the trial step: more friction for every buyer.

## For a lawyer

See the list in [plans and billing](../../spec/platform/plans-and-billing.md): whether the
waiver wording suits a service (Consumer Rights Directive Articles 16(a) and 14(3)), and
whether the pay button's label meets the rule for an order with an obligation to pay
(Article 8(2)). Neither wording is changed here.
