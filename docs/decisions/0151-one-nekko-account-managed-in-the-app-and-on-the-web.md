---
status: accepted
date: 2026-12-07
---

# 0151. One Nekko account, managed in the app and on the web

## Context

Nekko Agent users need to manage their subscription, see invoices and control
their data. The question is where this lives: a separate "Nekko Cloud" branded
site, inside the app only, or both.

Three real constraints:

1. **iPhone store rules.** Apple prohibits linking to subscription purchase
   pages from inside an iOS app in most regions. Phone users must have a web
   surface to subscribe and to manage billing.
2. **Lost device.** A person who lost their laptop must still be able to
   cancel, see invoices or delete their account without the app.
3. **Company buyers.** An accountant who needs to download invoices should not
   have to install the app to do so.

A fourth constraint drove the naming question: Nekko Cloud is the
infrastructure service (Relay, sync, cloud machines). Calling the account
"Nekko Cloud login" would imply a separate product and confuse people about
what they sign into.

## Options considered

1. **App only.** No web pages. Simpler, but breaks store rules, makes
   self-serve impossible without the app, and leaves company invoicing in a bad
   state.

2. **Web only (Nekko Cloud site).** A separate brand at a different URL,
   linking out from the app. Splits the experience and creates a second product
   identity where there is only one.

3. **Both, one account, Nekko Agent brand.** The same account surfaces live
   in the app (Settings > Account) and on the web (nekkoagent.com/account,
   the existing console renamed). Nekko Cloud is the name of the service, not
   the login. The app does everything the web does except take card payments
   (store rules permitting in some regions).

## Decision

Option 3: one Nekko account, Nekko Cloud is the service it unlocks.

Everything is doable in the app under Settings > Account, which replaces the
existing "Sync account" and "Nekko Cloud" items with one unified section. The
sync behavioral controls (what to sync, encryption) stay in a separate "Sync"
section below it. The same pages live at nekkoagent.com/account for phone
users who must pay on the web, for invoices, for lost-device access, and for
company billing.

The in-app billing management is first-party UI rather than delegating to the
Stripe Customer Portal, so the experience is consistent across app and web.
The Stripe portal remains available as a fallback for edge cases.

## Consequences

- Settings grows an "Account" section and loses the separate "Sync account"
  and "Nekko Cloud" items. The Sync section stays for sync-behavior controls.
- The existing nekkoagent.com/console is renamed /account and its nav updated.
  The URL /console redirects to /account to avoid breaking bookmarks.
- Phone apps show a read-only plan view and a "Manage billing" link that opens
  Safari (or Chrome on Android), not an in-app purchase UI for most regions.
  Where Apple's StC or Google's billing pilot allow external purchase links,
  the wording changes to "Subscribe at nekkoagent.com"; the backend is the
  same.
- The welcome letter (email, agent B) is not duplicated as an in-app screen.
  The walkthrough done step says "Check your email for a welcome from Nekko."
  One copy of a message, delivered once.
- Invoices carry a stable URL at nekkoagent.com/invoices/NL-YYYY-NNNNNN for
  sharing with accountants.
- The Settings navigation item is "Account", not "Nekko Cloud" or "Sync
  account". This is a breaking UX change from the current state; a migration
  note is not needed because Nekko Cloud is currently behind a team switch.
