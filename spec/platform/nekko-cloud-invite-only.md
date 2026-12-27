---
title: Nekko Cloud is invite-only while it goes live
area: platform
status: in-progress
---

# Nekko Cloud is invite-only while it goes live

Tracking: [#2932](https://github.com/nekko-labs/nekko-agent/issues/2932), go-live checklist [#2733](https://github.com/nekko-labs/nekko-agent/issues/2733). Decision: [0106](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0106-nekko-cloud-is-invite-only-behind-an-account-gate.md).

Coming soon and waitlist: [#4628](https://github.com/nekko-labs/nekko-agent/issues/4628). Decision: [0154](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0154-coming-soon-waitlist-while-nekko-cloud-is-beta-only.md).

## Goal

Nekko Cloud is switched on in production, but only accounts tied to Nekko Labs can use it. Everyone else sees a coming-soon screen and can join the waitlist; they are told it is invite-only for now.

## Acceptance criteria

- With `NEKKO_ACCOUNTS_ALLOWED_DOMAINS` and/or `NEKKO_ACCOUNTS_ALLOWED_EMAILS` set, signing in with an email that is not on the list (or not proven) answers 403 `account-not-available` and creates no user, signup link or token.
- Matching is case-insensitive; a domain matches exactly, so `mail.nekkolabs.com` and `evilnekkolabs.com` do not match `nekkolabs.com`.
- Every route that takes a Nekko Cloud token refuses a token whose account is not allowed (401), so narrowing the list cuts off existing devices.
- Healthz, beta signups, feedback, donations, the billing webhook and the public auth config stay open.
- With no env vars set (production default), behavior defaults to waitlist mode: new sign-ups are refused (403 `account-not-available`) and existing accounts (users row with matching `auth_subject`) are allowed through. Answers `open` only when `NEKKO_CLOUD_SIGNUP_MODE=open` is explicitly set.
- `GET /v1/cloud/availability` returns `{ "signups": "waitlist" | "open" }`. Public, any CORS origin. Defaults to `waitlist`.
- Signups posted to `/v1/signups` with `list: "cloud"` in waitlist mode get `early_access: true` in the database.
- An address confirmed on another list (the beta) joins the Cloud waitlist without a second confirmation email. One that also asks for product news it never agreed to is still asked. The answer is the same either way.
- The website's waitlist page shows Nekko beside the form. After joining it says "Check your email", in the same words for every address. Someone who signs in without an invite is told so, with the form below.
- The website's sign-in sends a code to an address with no account yet, as the apps do, so an invited person can create their account there. The gate above still refuses everyone else.
- Links in account and invite emails (`?signin=1`, `?to=plan`, `?to=invoices`, `?to=close`) go straight to sign-in. `/account/billing` and `/account/invoices` redirect there.
- Desktop and iPhone show "Nekko Cloud is coming soon" with a "Join the waitlist" action when availability is waitlist or the sign-in returns `account-not-available`.
- The desktop app and the Local Web UI send their waitlist form through `nekkod` (`waitlist:join` in `crates/nekkod/src/feedback.rs`, source `app-desktop` or `app-web`), never from the renderer: the renderer's CSP and its origin can't reach the API (#4985). The phones open `nekkoagent.com/beta` in the browser.
- Android shows the same coming-soon composable when the sign-in returns `account-not-available`.
- The pricing page shows "Coming soon" for the Pro price and replaces the CTA with "Join the waitlist" linking to `/account?source=pricing` in waitlist mode.
- `signInAllowed` in `auth.ts` is the single gate, asked by every sign-in (the apps' and Hypergate's pages) before an account is made; `isBetaAllowed` holds waitlist mode's rules; PR #4309 (team dashboard) adds the `invite_allow_list` table check to it without touching any other file.

## Status

Implemented in the API (`apps/nekko-agent-api`), desktop (`CloudSignIn.tsx`), iPhone (`CloudViews.swift`), Android (`CloudScreen.kt`), and website (`account/app.js`, `account/session.js`, `pricing.js`). No DB-backed allow-list table added; PR #4309 owns that via migration 0030. Production does not have `NEKKO_CLOUD_SIGNUP_MODE=open` set, so it defaults to waitlist mode on deploy.
