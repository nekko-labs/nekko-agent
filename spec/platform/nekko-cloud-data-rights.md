---
title: "Nekko Cloud data rights: deletion, export, consent, logs and alerts (2026-11-03)"
area: platform
---

# Nekko Cloud data rights

Issue: [#1611](https://github.com/nekko-labs/nekko-agent/issues/1611). Decisions: [0043](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0043-account-deletion-is-a-hard-delete-that-tears-down-cloud-machines-first.md), [0150](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0150-closing-an-account-has-a-grace-period-and-keeps-invoices.md). Runbook: [privacy incident](../../docs/runbooks/privacy-incident.md).

## Intent

Anyone with a Nekko Cloud account or a beta signup can get their data out,
have it deleted for good, and choose product emails separately from the beta.
Nekko Cloud keeps nothing about a person it does not need: its logs hold no
IP addresses or link tokens. When the service breaks, Nekko Labs hears about
it, and a breach has a written process with the 72-hour clock in it. This
covers the API service (`apps/nekko-agent-api`); the website and the apps
have their own parts (#1610 for the website).

## Account deletion (implemented 2026-11-03)

`DELETE /v1/account` with `Authorization: Bearer <nk_ token>`, the contract
the desktop and phone apps call:

- **204**: the account is gone. **401**: no valid token. **502**
  `{"error":"machine-teardown-failed"}`: a cloud machine could not be
  destroyed, and nothing was deleted; trying again is safe.
- Order: first every cloud machine the account ever had is destroyed on Fly
  (a machine Fly no longer has counts as destroyed), so nothing keeps running
  or billing and the pairing key in its environment goes with it. Then one
  transaction deletes the users row and everything that refers to it (device
  tokens, sync devices, keyrings, wraps, objects and usage, cloud machine rows
  and machine hours, all hard-deleted), deletes every signup row with the
  account's email, and puts the email's SHA-256 on the suppression list so the
  address is never mailed again. Last, the Supabase Auth user is deleted
  through the admin API (`SUPABASE_SERVICE_ROLE_KEY`). If Supabase fails, the
  answer is still 204: the Supabase user id waits in `pending_auth_deletions`
  and an hourly job retries it. Nothing else about the person is kept.
- Another account's data is never touched (tested).
- Not undoable. Signing in again afterwards makes a new, empty account.
- **Android client built** (#4284, 2026-12-07): `AccountDeleteScreen` requires the
  user to type their email to confirm, then calls `cloud.deleteAccount()` which
  clears local credentials first and calls `DELETE /v1/account` best-effort.
  Also satisfies Google Play account-deletion policy (5.1.1(v)).
- Planned: the iOS phone app (iPhone agent working in parallel, 2026-12-07) and the
  desktop app.

## Export (implemented 2026-12-07)

`GET /v1/account/export` answers with `Content-Type: application/json` and
`Content-Disposition: attachment; filename="nekko-export-<id>.json"`:

- **200**: JSON object with keys `account` (profile row), `sessions` (all
  tokens), `consentHistory` (every consent change), `signups` (beta/waitlist
  rows), `machineHours` (usage log). `syncDevices` and `machineRows` are
  included when present. Synced data is end-to-end encrypted; the person's own
  devices hold its readable copy, and the ciphertext is not useful to export.
  `billing` is included when simulated billing tables are present and contains
  `details` (invoice name, address, tax ID), `subscription` (status, plan,
  interval, trial end, renewal date, cancel flag), and `invoices` (up to 100
  most recent: id, number, status, total, currency, paid date).
- Rate-limited to 3 requests per hour per user (429 with `Retry-After`).
- **401**: no valid token.

**Android client built** (#4284, 2026-12-07): `cloud.exportDataBytes()` calls the
endpoint, writes the response to the app cache, and shares it via Android's share
sheet (`AccountExportFileProvider`, authority `${applicationId}.exports`). Rate-limit
(429) surfaces as a user-visible error.

Planned: the Export button in the desktop and phone apps (tasks F, G, H).

## Closing an account (implemented 2026-12-07)

Decision: [0150](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0150-closing-an-account-has-a-grace-period-and-keeps-invoices.md).

`POST /v1/account/closure`: begins the closing process.

- Calls the billing cancellation hook so the subscription ends immediately.
- Revokes all API tokens so the session cannot be used for new work.
- Sets `delete_at = now() + 14 days` on the user row (a grace period).
- Fires the `account_closing` lifecycle event (triggers a farewell email).
- **204**: closure started. **401**: no valid token. **409**: already closing.

`POST /v1/account/closure/cancel`: reopens the account during the grace period.

- Clears `delete_at`, issues a new token, fires `account_reopened`.
- The person signs in first (their tokens were revoked at closure), which
  issues a new session token; calling `/v1/auth/me` with it shows
  `closing: { deleteAt }` so the app can offer to reopen.
- **200** with a new token and the account object. **400** if not closing.

After the grace period, an hourly job (`sweepClosedAccounts`) deletes the
account through the same `deleteAccount` as `DELETE /v1/account`, orgs it alone
owns included. If billing or a cloud machine can't be stopped, the account
stays, `ALERT_EMAIL` is told and the next run tries again. Reopening before the
row is deleted wins. Either way of deleting also removes the name and address
kept from opening shared files. Invoices are retained for tax law (GDPR
Art. 17(3)(b)); the invoice `user_id` column becomes NULL (migration 0025,
`ON DELETE SET NULL`).

**Android client built** (#4284, 2026-12-07): `AccountCloseScreen` lists what gets
deleted vs. kept for law (invoices, Art. 17(3)(b)); `cloud.closeAccount()` calls the
endpoint and signs out locally. `cloud.cancelClosure()` calls the cancel endpoint and
refreshes the account view. `AccountScreen` shows a reopen banner when
`account.closing != null`.

Planned: the Close account screen in the desktop and phone apps (tasks F, G, H).

## Signed-in devices (implemented 2026-12-07)

`GET /v1/account/sessions`: lists all active (non-revoked) API tokens with
`id`, `label`, `createdAt`, `lastUsedAt`, and a `current` flag for the
calling token.

`DELETE /v1/account/sessions/:id`: revokes a specific token by its id.

`POST /v1/account/sessions/revoke-others`: revokes every active token except
the one making the request; answers `{ revoked: N }`.

**Android client built** (#4284, 2026-12-07): `AccountSessionsScreen` shows active
sessions with per-device sign-out and "Sign out all other devices". `cloud.revokeSession`,
`cloud.revokeOtherSessions`.

Planned: the Signed-in devices screen in the desktop and phone apps (tasks F, G, H).

## Profile and consent withdrawal (implemented 2026-12-07)

`GET /v1/account/profile`: returns `{ displayName, marketing, productUpdates, setup, look, lookRev }`.
`setup` is the app's setup answers (#4621, [decision 0173](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0173-setup-answers-are-kept-readable-with-the-account.md)),
null until the app saves some. A `PUT` merges its known fields, null forgets
one, and a wrong value answers 400. The export has them as `account.setup`;
they go with the account.
`look` is the profile's name, colour and icon (a cat's id or an uploaded picture up to 128 KB), kept readable so every
signed-in device shows it on any plan ([decision 0206](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0206-one-profile-is-the-same-on-every-device.md), 2026-12-31). A `PUT` replaces it whole and adds one to
`lookRev`. The export has it as `account.look`; it goes with the account.

`PUT /v1/account/profile`: updates any subset of those fields. Consent changes
are appended to `consent_history` with the field kind, new value, and
`policyVersion` (defaults to `"1"`), satisfying GDPR Art. 7(3) (withdrawal
must be as easy as giving consent) and Art. 17 (right to erasure of consent).

`consent_history` is included in the data export and deleted when the account
is hard-deleted (cascade).

**Android client built** (#4284, 2026-12-07): `AccountScreen` shows email consent
toggles (marketing, productUpdates); `cloud.accountProfile()` / `cloud.updateProfile()`.
Email preferences saved optimistically.

Planned: the profile and consent screen in the desktop and phone apps (tasks F, G, H).

## Marketing consent (implemented 2026-11-03)

- `POST /v1/signups` takes optional `marketing` (boolean, default false) and
  `policyVersion` (letters, digits, `.`, `_`, `-`, at most 32 characters);
  anything else in those fields answers 400. They are stored as
  `signups.marketing_opt_in` and `signups.policy_version`.
- A repeat signup replaces both: each signup is a new statement of what the
  person agreed to.
- Rows from before this change stay `marketing_opt_in = false`: their consent
  was bundled with the beta request.
- Beta mail (the confirmation email, invites) never depends on the flag. Any
  product-update mail goes only to rows with `marketing_opt_in = true` and not
  suppressed. No such mail is sent today.
- The website's unticked "Send me Nekko news too" box is #1610.

## Log redaction (implemented 2026-11-03)

- A request log line holds method, path (no query string), status and
  timing. No client IP, port or host, so the tokens in the confirm and
  unsubscribe links never reach a log. Errors keep type, message, code and
  stack, never a driver's extra fields (Postgres quotes row values there).
- 404s answer without Fastify's own "Route not found" line, which held the
  full URL.
- Rate limits still count by IP, in memory only; nothing stores it.
- Feedback and donations stay unlogged entirely.

## Error alerting (implemented 2026-11-03)

- With `ALERT_EMAIL` set (and `RESEND_API_KEY`), a 5xx answer or a failed
  background job (purges, machine-hours sweep, Supabase retries) emails that
  address through Resend, at most once per 15 minutes. The email names the
  route pattern and status, or the job, and the time; never a body, address,
  IP or id. Off when `ALERT_EMAIL` is unset.
- Unverified: a live alert from production (needs the secret set).

## Breach process (implemented 2026-11-03)

[docs/runbooks/privacy-incident.md](../../docs/runbooks/privacy-incident.md):
how an incident is noticed, Philip decides, the 72-hour report to the
supervisory authority (Art. 33), when users are told (Art. 34), what to
record, and the vendor contacts.

## Retention

Unchanged here (`src/retention.ts`): unconfirmed signups are deleted 30 days
after their last confirmation email, unsubscribed rows at once.
