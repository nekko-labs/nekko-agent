---
title: "Nekko Cloud legal pages: Terms, subscription terms, DPA, subprocessors, and launch privacy policy"
area: platform
status: draft
---

# Nekko Cloud legal pages

Tracking: [GitHub issue linked in PR]. Legal review: Floop #4595 (Philip's task).

## Intent

Publish the legal documentation needed to open Nekko Cloud to the public: Terms of Service, Subscription and refund terms, Data Processing Addendum, Sub-processors list, and an updated privacy policy. All pages are drafted and pending legal review.

## Pages

| Page | URL path | Status | Notes |
| --- | --- | --- | --- |
| Terms of service | `/terms` | Draft, noindex | Covers software licence vs. hosted service, eligibility (16+ free, 18+ paid), acceptable use, AI output disclaimer, agent-action responsibility, third-party provider terms, content licence, fees (refer to subscription terms), suspension, liability (12-month fee cap), indemnity (business only), governing law [placeholder], export controls. |
| Subscription and refund terms | `/subscription-terms` | Draft, noindex | Trial (no card, early-card bonus mechanism described), trial end, renewal, 2-click cancellation, plan changes with proration, failed payments, refund policy, EU/UK 14-day withdrawal right (mentioning the in-app "Withdraw from contract here" button, Directive (EU) 2023/2673) and express-consent waiver, taxes, invoices, 30-day price-change notice, EU/UK national ADR body directory (consumer-redress.ec.europa.eu/dispute-resolution-bodies; ODR platform closed 20 July 2025 per Regulation (EU) 2024/3228). |
| Data Processing Addendum | `/dpa` | Draft, noindex | GDPR Art. 28 terms; SCCs Module 2/3 (EC Implementing Decision 2021/914) incorporated by reference; UK Addendum (ICO, v B.1.0, March 2022); 14-day sub-processor change notice; security measures annex; data return and deletion; liability aligned to Terms. |
| Sub-processors | `/subprocessors` | Draft, noindex | Fly.io (API: iad/Virginia, Relay: nrt/Tokyo), Neon (us-east-1), Vercel (US), GitHub (US), Supabase (US), Stripe (US), Resend (US), PostHog (US cloud), Apple APNs (US), Google FCM (US). Regions marked "to confirm" where not verified from config. |
| Privacy policy (launch version) | `/privacy-next` | Draft, noindex | Replaces `/privacy` at launch. Adds: billing (Stripe) section, invoice retention table (by country, 5-10 years), trial abuse prevention (email hash), 14-day account closing grace period, self-serve export via account settings, EU/UK representative placeholders, CCPA/CPRA section, Japan APPI cross-border section, expanded retention table, 18+ minimum for paid accounts. Current `/privacy` unchanged. |

## Draft status at 2026-12-07

All five pages exist on the `nekko-cloud/legal-drafts` branch as HTML files in `apps/website/`. They carry a "Draft. Takes effect when Nekko Cloud opens to the public. Pending legal review." banner. All five have `<meta name="robots" content="noindex">` and are disallowed in `robots.txt`. None appear in `sitemap.xml` or the site navigation.

## What flips at launch

When lawyer review is complete (Floop #4595), Philip resolves placeholders and clears:
1. `[STATE]` and `[governing law / arbitration]` placeholders in `terms.html`.
2. EU and UK representative names and addresses in `dpa.html` and `privacy-next.html`.
3. SCC governing-law member state in `dpa.html`.
4. "to confirm" items in `subprocessors.html` (Neon and Supabase actual regions, Resend storage location, Vercel log retention).
5. Add the effective date to each page. Each page already shows its version (`Version 2026-12-07 · Last updated: 7 December 2026`, #4622); a text change bumps both. `ONBOARDING_TERMS_VERSION` is the newer of the Terms' and the privacy policy's versions, so setup records the agreement again when either changes (a website test fails if they differ).
6. Remove the draft banner from all pages.
7. Remove `noindex` meta tags from all pages.
8. Remove `Disallow` entries for these paths from `robots.txt`.
9. Add links to Terms and Privacy from the sign-up flow, checkout and footer (Tasks E and F).
10. Add `/terms` and `/subscription-terms` to `sitemap.xml`.
11. Rename `privacy-next.html` to `privacy.html` (replacing the current version).
12. Confirm tax registrations are in place before accepting payments (Floop #4596).
13. Confirm EU/UK representative appointments are in place (Floop #4597).

## EU/UK compliance updates (Floop #4636-#4639)

- **Floop #4639 (ODR reference):** The EU ODR platform at ec.europa.eu/consumers/odr closed 20 July 2025 (Regulation (EU) 2024/3228). `subscription-terms.html` (Section 12) and `terms.html` (Section 13) now reference the EU national ADR body directory at consumer-redress.ec.europa.eu/dispute-resolution-bodies instead.
- **Floop #4638 (withdrawal button):** `subscription-terms.html` Section 5 now names the in-app "Withdraw from contract here" button as the primary way to exercise the statutory 14-day right, per Directive (EU) 2023/2673 (applies 19 June 2026). The lawyer review note references this directive.
- **Floop #4636 and #4637:** documented in `plans-and-billing.md` (API-side changes). No legal page changes needed beyond the above.

## What is not covered here

- DPAs with Nekko Labs' own vendors (Fly.io, Supabase, Resend, Stripe, PostHog) are Philip's task (Floop #4597 / T8).
- Arbitration, class-action waiver and venue selection need lawyer input before going live.
- Price-change notice mechanism in the billing API and emails (Tasks A and B).
- Express-consent withdrawal waiver checkbox in the checkout UI (Task E).
- Cancel button in the app and on the account web page (Tasks F and G).
- Annual renewal reminder emails (Task B).
- Invoice download UI (Tasks C and G).
- Lawyer must review withdrawal waiver wording and refund rule (CRD Art. 14(3), Directive (EU) 2023/2673, UK CCRs 2013 Reg. 36) before billing goes live.
- ADR body registration (opt-in to a specific national ADR scheme) is Philip's task (Floop #4595).
- VIES retry job for `pending` VAT IDs not yet built.

## Legal risk review

See `obsurdian/projects/nekko-agent/reports/legal-risk-review-2026-12-07.md` (private, not committed here).
