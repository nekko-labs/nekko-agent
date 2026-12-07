---
status: accepted
date: 2026-12-07
---

# 0154. Coming soon and waitlist while Nekko Cloud is beta-only

## Context

Decision 0106 introduced an env-var allow-list (`NEKKO_ACCOUNTS_ALLOWED_DOMAINS`,
`NEKKO_ACCOUNTS_ALLOWED_EMAILS`) so only Nekko Labs employees could sign in.
Production does not have those vars set today, meaning the gate was not active.

Nekko Cloud is not yet open to the public. We need to:

1. Show non-beta visitors a "coming soon" screen instead of a broken sign-in.
2. Let them join the waitlist so we can notify them when Cloud opens.
3. Keep beta testers (existing account rows) working without any change.
4. Flip to fully open with a single env var once we are ready.

Tracking: [#4628](https://github.com/nekko-labs/nekko-agent/issues/4628).

## Decision

### Availability defaults to waitlist

`GET /v1/cloud/availability` returns `{ "signups": "waitlist" | "open" }`. It
answers `"open"` only when `NEKKO_CLOUD_SIGNUP_MODE=open` is explicitly set.
When nothing is configured (production default) it answers `"waitlist"`. This
is the opposite of the old "open unless restricted" posture and reflects that
Cloud is still beta-only.

### API refuses new accounts in waitlist mode

When `NEKKO_CLOUD_SIGNUP_MODE` is unset (or anything other than `"open"`), the
account-creation endpoint (`POST /v1/auth/session`) refuses emails that are not
already in the system:

- Existing accounts (a `users` row whose `auth_subject` matches) are allowed.
- Emails matching `NEKKO_ACCOUNTS_ALLOWED_EMAILS` or domains matching
  `NEKKO_ACCOUNTS_ALLOWED_DOMAINS` are allowed.
- Everyone else gets 403 `account-not-available`.

This check lives in `isBetaAllowed(db, subject, email)` in `auth.ts`. A single
function is the extension point: PR #4309 (team dashboard) adds the
`invite_allow_list` table (migration 0030) to it without touching any other
file.

No new DB table is introduced in this PR. The rule today is "existing account
OR on the env allow-list."

### No DB-backed beta list in this PR

The team dashboard (PR #4309, branch `nekko-cloud/team-dashboard-spec`) owns
the `invite_allow_list` migration (0030). Adding a competing table here would
cause a migration conflict and duplicate ownership. The `isBetaAllowed` function
boundary guarantees that the dashboard agent can wire up its table in one place.

### Signups tagged as early access

A `POST /v1/signups` with `list: "cloud"` in waitlist mode stores
`early_access: true`. This lets us give early-access perks (a discount, an
extended trial) to people who signed up before general availability without
querying by date.

### Client-side coming-soon screens

Each surface fetches availability before showing the sign-in, and also catches
403 `account-not-available` from the sign-in itself, to handle the case where
the person is a beta tester on a different device:

- **Desktop**: `CloudSignIn.tsx` gains a `waitlist` step rendered before
  OAuth/email, pre-fillable from the email the user typed.
- **iPhone**: `CloudSignInView` gains a `showComingSoon` state flag; it shows
  `comingSoonBody` when set, with a "Join the waitlist" link to
  `nekkoagent.com/beta?source=ios` and an "I already have an account" bypass.
- **Android**: `CloudRunner` stores `errorCode`; `CloudSignIn` renders the new
  `CloudComingSoon` composable when it equals `"account-not-available"`.
- **Website account page**: availability is fetched before the sign-in flow;
  a `showComingSoon()` function renders inline without a page navigation.
- **Pricing page**: the Pro tier shows "Coming soon" for the price and
  "Join the waitlist" for the CTA in waitlist mode.

## Consequences

- Production does not need a config change to enter waitlist mode; it is on by
  default on deploy.
- Switching to open requires `NEKKO_CLOUD_SIGNUP_MODE=open` on the Fly app.
- Beta testers keep working with no action on their part.
- The team dashboard agent can extend `isBetaAllowed` without reading this PR.
