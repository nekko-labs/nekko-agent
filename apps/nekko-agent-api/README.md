# nekko-agent-api (Nekko Cloud)

The code project for **Nekko Cloud**, the hosted side of Nekko Agent. It runs as
the Fly app `nekko-agent-api` and is the public backend behind nekkoagent.com.

What lives here:

- **The API service** (`src/`, deployed): beta signups now. Fastify on one small
  Fly.io machine, Postgres on Neon's free plan. It is its own npm package (not a
  root workspace) so the image holds only this folder.
- **Cloud accounts**: not here yet. The earlier hosted-edition prototype (one TS
  host per account) was deleted with the TS engine; PF14 step 4 designs
  accounts on a shared, multi-tenant nekkod, and this service is where their
  sign-up, login and billing will live.
- **Relay** (the product) is part of Nekko Cloud but a separate service:
  [`apps/relay-server`](../relay-server). This service is where Relay's
  permissions and user auth will live: the relay already asks
  `NEKKO_RELAY_AUTHZ_URL` before it lets an agent enroll, and that URL will
  point here once accounts exist.

Planned: serve this service on `api.nekkoagent.com` (today it answers on its Fly
hostname).

## Management console pilot

The website serves `/console`. Sign-in respects the account gate; the browser keeps its bearer in memory only and revokes it on sign-out. Billing happens at Stripe. Keep the pilot unlinked until live identity and billing have been exercised.

Set `NEKKO_PRIVACY_REVIEWER_SUBJECTS` to comma-separated verified Supabase subject IDs only after assigning a human to monitor the queue. Unset, the case APIs are absent and customers are directed to email. Organization roles and the feature-switch staff list do not grant review access. Removing a subject takes effect on service restart. Cases store type, status, times and actor IDs, not export contents, documents or free text. History is removed with the account; org activity is removed with the org. No legal hold or certified retention guarantee is implied.

- GET/POST `/v1/privacy/cases`: one's latest 100 cases or submit an export or erasure request. One open case per type.
- GET `/v1/staff/privacy/cases`: oldest 100 open cases. PATCH `/v1/staff/privacy/cases/:id` to reviewing then closed. Transitions are transactional. Verify identity, fulfill separately and notify the requester before recording closure. Review never exports data or deletes an account.
- GET `/v1/orgs/:orgId/activity`: owner/admin only, latest 100 recorded organization, membership and invitation changes. No historical backfill.

For loopback testing, generate design tokens with the website build, then start `npm run dev:local` in this package with `DEV_WEB_CONSOLE=1` and open http://127.0.0.1:4330/console. Uses in-memory Postgres and fake codes. Never deploy the local development identity provider.

## Endpoints

- `POST /v1/connector-oauth/atlassian/token` with JSON `{ grant_type: "authorization_code", code, redirect_uri, code_verifier? }`
  or `{ grant_type: "refresh_token", refresh_token }`. Forwards to
  `https://auth.atlassian.com/oauth/token` with the app's client id and secret
  and returns Atlassian's status and JSON unchanged (decision 0183). No account
  needed (the desktop calls it before Nekko Cloud sign-in); 30 per IP per
  minute; only `redirect_uri` `https://nekkoagent.com/auth/connect` is accepted;
  nothing is logged or stored. 503 while the env vars below are unset, 502 when
  Atlassian is unreachable. Env (Fly secrets, set by Philip; agents never handle
  the values): `NEKKO_ATLASSIAN_CLIENT_ID`, `NEKKO_ATLASSIAN_CLIENT_SECRET`.
- `POST /v1/signups` with JSON `{ email, name?, list?, source?, utm?, marketing?, policyVersion?, website? }`.
  `marketing` (boolean, default false) is the separate "also send me product
  updates" consent and `policyVersion` (at most 32 of `A-Za-z0-9._-`) the
  privacy policy version the form showed; both are stored on the row and a
  repeat signup replaces them. Beta mail never depends on `marketing`; any
  product-update mail must go only to `marketing_opt_in` rows.
  `list` defaults to `beta` and must be `beta`, `app` or `cloud` (`LISTS` in
  `src/signups.ts`; each list is its own row with its own daily confirmation
  email, so callers can't make up lists). `source` keeps a page path only, `utm` keeps
  `utm_*` keys only, anything else is dropped. `website` is a honeypot the form
  hides; a filled one gets a fake success. Always answers `202 {ok:true}` on
  valid input, new or repeat, so the form can't reveal who is on the list.
  Browser calls are accepted only from `ALLOWED_ORIGINS`; 5 per IP per hour.
  Double opt-in: a pending signup gets one "Confirm you want to join the Nekko
  Agent beta" email (Resend, from `hello@mail.nekkoagent.com`, reply-to
  `hello@nekkoagent.com`), at most one per list row per day. The email never
  includes the name: anyone can sign up any address, so it carries no text the
  sender chose. Without `RESEND_API_KEY` the signup saves and the email is
  skipped with a log line. An address in `email_suppressions` is not stored at
  all (same `202` answer).
- Confirmation retry: hourly (and on start), pending signups never emailed
  (the send failed, or there was no Resend key yet) are sent their
  confirmation, 50 at a time. A failure records `confirmation_failed_at`
  (the first one only).
- `GET /v1/signups/confirm?token=` opens a page that posts back by itself once
  it is visible in a browser, so the click in the email is the only one. The
  `POST` uses the link (only its SHA-256 is stored; 7 days) and marks the signup
  `confirmed`. The `GET` alone never confirms, because mail security scanners
  open every link in a message; a scanner that also runs the page can. Without
  scripts the page has a **Confirm my email** button. Opening a used link again
  shows the same page. Only the newest email's link works. A confirmed beta signup
  gets a permanent `beta_number` (migration 0045), shown on its card. The pages
  are in `src/signup-pages.ts`.
- `GET /v1/signups/unsubscribe?token=` shows an **Unsubscribe** button;
  `POST` (that button, or RFC 8058 `List-Unsubscribe-Post` from mail apps'
  own Unsubscribe button) unsubscribes. It deletes the address's signup rows
  and keeps only a SHA-256 of it in `email_suppressions`; a later signup of
  that address is not stored and gets no email.
- Retention: every 6 hours (and on start), in one transaction: pending signups
  not confirmed within 30 days of their last confirmation email; pending
  signups never emailed whose first send failed more than 30 days ago; rows
  for a suppressed address; and any row marked `unsubscribed`. A pending
  signup never tried is kept for the retry. Confirmed, invited and joined rows
  are never touched.
  Links point at `PUBLIC_URL` (default `https://nekko-agent-api.fly.dev`).
- `/v1/sync/*`: end-to-end encrypted sync for Pro and Enterprise (plan `team`) (see
  [docs/SYNC-ENCRYPTION.md](../../docs/SYNC-ENCRYPTION.md)). Bearer `nk_` tokens
  (stored as SHA-256); the service stores only ciphertext, opaque ids and
  revisions and never holds a key that opens them. Writes need `users.plan` in
  `pro`/`team` (402 otherwise); reading, revoking and `DELETE /v1/sync` work on
  any plan.
- `/v1/fleet`: experimental **user-owned computer discovery**, not hosted
  machines or remote execution. Routes exist only with `NEKKO_FLEET_ENABLED=1`
  (also in `dev:local`). All discovery/publish/heartbeat calls require a live
  sync device with a wrap and proof for the current encrypted-account epoch;
  account sign-in alone is insufficient. `GET` lists this account's encrypted
  descriptors and 90-second presence leases; `PUT /self` publishes only the
  caller's computer with `{keyId, revision, descriptor}`; `POST /self/heartbeat`
  renews its lease (held in memory, `src/presence.ts`; the database's last-seen is written when the computer comes online and hourly); `DELETE /self` withdraws it. Publishing/heartbeats need
  Pro/Enterprise; reads and withdrawal remain available after downgrade. Descriptors
  are capped at 16 KiB, with at most 100 retained advertisements per account.
  Sign-out, expiry, revocation and key rotation invalidate discovery. Desktop
  enrollment, descriptor crypto, phone connections and local-model execution
  are **not implemented by these routes**. Keep disabled until those are
  verified. See [account fleet spec](../../spec/phone/account-synced-computer-fleet.md).
- `/v1/orgs`: **organizations and their shared computer fleet** (decision 0086,
  [spec](../../spec/platform/organizations.md)). Routes exist only with
  `NEKKO_ORGS_ENABLED=1` (always on in `dev:local`), independent of the account
  fleet flag. `NEKKO_ORGS_ALLOWED_EMAILS` (comma-separated, lower-cased) limits
  who may create orgs, accept invites or call the org fleet routes (403
  `orgs-not-available`); unset allows everyone. All routes are Bearer `nk_`,
  `Cache-Control: no-store`, inside the authenticated rate limit. Wire shapes:
  `Org {id, name, role, keyId, memberCount, createdAt}`,
  `Member {userId, email, role, addedAt, you}`, `Invite {id, email, role, createdAt, expiresAt}`,
  `FleetComputer {deviceId, userId, orgKeyId, revision, descriptor, seenAt, expiresAt, online, you}`.
  - `GET /v1/orgs` -> `{orgs, invites}` (invites addressed to the caller's email:
    `{id, orgId, orgName, role, invitedBy, expiresAt}`). `POST /v1/orgs {name}` (Pro/Enterprise,
    201, caller becomes owner; 409 `org-limit` at 20 orgs). `GET /v1/orgs/:orgId`
    -> `Org & {members, invites}` (invites for owner/admin only). `PATCH` rename
    (owner/admin), `DELETE` (owner, 204). A non-member gets 404 `not-found` on every
    org route; a member without the role gets 403 `forbidden`.
  - `POST /v1/orgs/:orgId/invites {email, role?}` (owner/admin, role `admin` or
    `member`, 201; 409 `invite-exists`, `already-member`, `org-full`). No email is sent
    yet. `DELETE /v1/orgs/:orgId/invites/:inviteId` (204). `POST /v1/orgs/invites/:inviteId/accept`
    -> `Org` (the account's email must match; otherwise 404; 410 `invite-expired`;
    invites last 14 days).
  - Members in pages: `GET /v1/orgs/:orgId?limit=` answers the first page and `nextMember`;
    `GET /v1/orgs/:orgId/members?limit=&after=` -> `{members, next}`, in user-id order. `limit` is
    1 to 1,000 and `after` a user id; anything else is 400 `bad-page`. Without `limit` everyone is
    returned.
  - `DELETE /v1/orgs/:orgId/members/:userId`: owner removes anyone, admin removes
    members, anyone removes themself. 409 `last-owner`. Deletes that user's org
    computers and answers `{rotateKey: true}` (the server holds no key, so a
    key-holding client rotates).
  - `PUT /v1/orgs/:orgId/key {keyId, proof?}`: advance the org-key epoch to exactly
    current + 1 (409 `org-key-epoch` with `currentKeyId`); owner/admin on an unlocked
    device; answers `{keyId}`. Older-epoch computers stay stored but are hidden
    until republished.
  - Org fleet: `GET /v1/orgs/:orgId/fleet?limit=&after=` -> `{orgKeyId, computers, next}`, in
    device-id order, each with its owner's `email` and without `descriptor`;
    `GET .../fleet?devices=<id>,<id>` (up to 200) -> those rows with descriptors, so an app opens
    only the ones it hasn't seen at that revision. With neither, as apps from before pages ask:
    the first 100 with descriptors, the caller's own first;
    `PUT /v1/orgs/:orgId/fleet/self {orgKeyId, revision, descriptor}` (Pro/Enterprise; 201
    first time, 200 after; 400 `bad-descriptor`, 409 `org-key-epoch` / `revision` /
    `fleet-full`); `POST .../fleet/self/heartbeat` (409 `publish-required`);
    `DELETE .../fleet/self` (204, any plan, no unlock, needs a device token). Reads,
    publish and heartbeat need org membership **and** an unlocked device (403
    `needs-synced-device`), like the account fleet. A computer is listed only for the
    org's current key, from a current member's unrevoked device with a live,
    proven token. 90-second presence lease. Limits: 5,000 members (open invites
    count) and 5,000 computers per org, 20 orgs per user. `NEKKO_ORG_MAX_MEMBERS` and
    `NEKKO_ORG_MAX_COMPUTERS` (1 to 100,000) change the first two for a deployment.
    Heartbeats have a rate limit of their own, per address: three a minute for each computer an
    org may hold. `npm run probe:orgs` load-tests one org of 5,000.
- `GET /v1/auth/config`, `POST /v1/auth/session`, `GET /v1/auth/me`,
  `DELETE /v1/auth/session`: sign-in.
  `GET /v1/auth/me` also answers `account.staff` (a Nekko team account) and
  `account.features` (`{billing}`: what this account may see).
- `/v1/features`, `/v1/staff/features`: **switches for unreleased Cloud features**
  (decision 0092, [spec](../../spec/platform/plans-and-billing.md)). Each is `off`
  (the default), `team` (team accounts only) or `on` (everyone). `GET /v1/features`
  (Bearer optional) -> `{staff, features: {billing}}`; anonymous callers see only
  what is on for everyone. Team accounts only, 404 for anyone else:
  `GET /v1/staff/features` -> `{features: {billing: "off"}, available}` and
  `PUT /v1/staff/features/:key {state}`. A team account is an email on
  `NEKKO_STAFF_EMAILS` (default philip, davide, travis and matt @nekkolabs.com)
  whose address was proven at sign-in (`users.email_verified`); an account made
  before migration `0016` qualifies after signing in again.
- `POST /v1/s/:id/live` and the WebSocket `/v1/live`: **editing a shared file together**,
  behind `library-multiplayer`. Rooms pass on sealed frames and live in this process's memory
  ([protocol](../../docs/library-live-protocol.md)).
- `/v1/billing/*`: **plans and billing on Stripe**. Present only with
  `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, and every route but the webhook
  and the return page answers 404 unless the `billing` switch is on for the caller.
  `GET /v1/billing/plans` (Bearer optional) -> `{plans: [{id, amount, currency, interval}], trialDays}`
  (the monthly and, with `STRIPE_PRICE_PRO_YEARLY`, the yearly price, read from Stripe, cached an hour).
  `POST /v1/billing/checkout {plan: "pro", interval?: "month"|"year", code?}`
  -> `{url, trialDays, offer, codeStatus}`: a Stripe Checkout page with the trial (`NEKKO_BILLING_TRIAL_DAYS`,
  none by default) and `allow_promotion_codes`, or the code from a discount link pre-applied as a Stripe
  Promotion Code (`src/offers.ts`; its `trial_days` metadata lengthens the trial; an unknown, inactive,
  expired or used-up code never blocks checkout, `codeStatus` says why). `GET /v1/offers/:code`
  (Bearer optional) -> `{valid, kind, title, detail}` for a code Stripe or a referral says is valid, else 404 (409 `already-subscribed` on a paid plan;
  the first call makes the account's Stripe customer). `POST /v1/billing/portal` ->
  `{url}` of the Customer Portal (409 `no-billing-account` for a plan set by hand).
  Referrals (same billing gate): `GET /v1/referrals/me` -> `{eligible, code, link, referred,
  credited, creditedThisYear, capPerYear, creditCents, friendTrialDays}` (`{eligible: false}` on Free;
  the code is made on first use); `PUT /v1/referrals/attribution {code}` -> `{result}`
  (`attributed`, `already`, `self`, `unknown`). The webhook's `invoice.paid` (amount above zero) credits
  the inviter's Stripe customer balance once per referred account, capped per year (`src/referrals.ts`).
  Referrals are off until `NEKKO_REFERRALS_ENABLED=true`; their terms are `NEKKO_REFERRAL_TRIAL_DAYS`,
  `NEKKO_REFERRAL_CREDIT_MONTHS` and `NEKKO_REFERRAL_CAP_PER_YEAR`, and the credit is that many months
  of the monthly price (`STRIPE_PRICE_PRO`) as Stripe has it. No price, code or term is kept in the repo;
  `scripts/stripe-setup.mjs --offers <private file>` creates the Stripe side.
  `GET /v1/billing/return?result=done|canceled|managed`: the page Stripe sends the
  browser back to. `POST /v1/billing/webhook`: Stripe's signed events (raw body,
  five-minute window); on `checkout.session.completed` and `customer.subscription.*`
  the service asks Stripe for the customer's subscriptions and sets `users.plan`
  from them (active, trialing or past due keep the plan). Enterprise (plan `team`) is "talk to us" until
  seats exist, so only `STRIPE_PRICE_PRO` is read.
- `DELETE /v1/account` (Bearer `nk_` token): deletes the account for good
  (decision 0043). Destroys every cloud machine it had on Fly first (502
  `machine-teardown-failed` and nothing deleted if one can't be), then in one
  transaction deletes the user and everything referring to it, deletes its
  signups and puts the address's hash in `email_suppressions`; last, deletes
  the Supabase Auth user (`SUPABASE_SERVICE_ROLE_KEY`; a failure waits in
  `pending_auth_deletions` and is retried hourly). 204, or 401 without a valid
  token. The app signs in to Supabase Auth and
  trades the access token here for its own `nk_` device token (180 days from
  last use). Supabase proves identity only; accounts, plans and data stay in
  this database.
- `POST /v1/donations`, `DELETE /v1/donations/:id`: opt-in samples sealed to
  the offline research key. Unauthenticated, not request-logged, no sender
  columns; withdrawn with the device's delete token, expired after 180 days.
- `/v1/runners/*`: **CI runner picker** (decision 0064, `spec/automation/ci-runners.md`), behind the
  `ci-fleet` feature switch (404 while off for the caller). `PUT /v1/runners/presence` (Bearer `nk_`,
  Pro or Enterprise, else 402) takes `{runners: [{label, repos: ["owner/name"], free: {macos, linux}}]}`
  (at most 8 runners, 20 repos each, counts 0 to 16) and answers `{leaseSeconds: 90}`;
  `DELETE /v1/runners/presence` withdraws on any plan. `POST /v1/runners/pick` takes a GitHub
  Actions OIDC token (issuer `token.actions.githubusercontent.com`, audience `nekko-cloud`, RS256
  against GitHub's published keys, cached an hour) and `{label, guest}`, and answers `{runsOn}`:
  `["self-hosted", label]` (or `label-linux`) for a live runner serving the token's repository
  with a VM free after holds, else null. A pick holds that VM 3 minutes. Nothing is stored: presence
  and holds live in this process, so a restart sends jobs hosted until the next beat.
- `/v1/machines`: **Nekko Cloud machines** (decision 0017, `spec/phone/nekko-cloud-machines.md`):
  a sandboxed machine per user that the phone pairs with like any computer.
  `GET` lists them; `POST {name?, region?, scope?}` (Pro and Enterprise, at most 3)
  mints a relay room, a pairing key and a one-time pairing code, starts the
  machine on Fly with them in its environment, and answers the pairing link
  once (only the key's hash is stored, so this service can never open the
  machine's relay frames); `GET /:id`, `PUT /:id/scope` (what the phone lets
  the cloud see: `repos`, `privacyShield`, `memory`, `syncBack`; applies on
  the next start), `POST /:id/stop`, `POST /:id/start` (metered against the
  plan's machine hours), `DELETE /:id`. `POST /v1/relay/authorize` is the
  relay's enrolment gate (`NEKKO_RELAY_AUTHZ_URL`): a machine's `nkm_` access
  token as a Bearer. On when `FLY_API_TOKEN` and `FLY_MACHINES_APP` are set
  (`NEKKO_RELAY_URL`, `NEKKO_MACHINE_IMAGE` optional); the routes are absent
  otherwise. Tests run against an in-memory driver.
- `POST /v1/plugins/installs` `{ id, receipt }`: one install of a plugin from
  Nekko's catalog (`src/plugin-installs.ts`). Unauthenticated, not
  request-logged, 60 per IP per hour (counted in memory). `receipt` is a random
  id for that one install, so a retry counts once. An id the catalog doesn't
  list is dropped with the same answer.
- `GET /v1/plugins/counts`: `{ <plugin id>: installs }`, cacheable for an hour.
- `POST /v1/feedback`: the quick note from any app's Send feedback sheet,
  `{ message, app? }` (`src/feedback.ts`). Unauthenticated, not request-logged,
  10 per IP per hour (counted in memory). `app` comes only when the sender
  switched on "Include app info", and only `app`, `version`, `os`, `osVersion`
  and `arch` are kept. A body with `screenshots` is refused here.
- `POST /v1/feedback/screenshots`: the same note with 1 to 3 screenshots,
  `{ message, app?, screenshots: [{ type, data }] }`, `data` base64 of a PNG or
  JPEG up to 5 MB (`src/screenshots.ts`). Each must be a whole, well-formed
  image of its type (`400 bad-screenshot` with its index otherwise, and nothing
  is stored); metadata is stripped before storing. Counts against the 10 notes
  per IP per hour, plus 3 with screenshots per IP per hour and 2 uploads at
  once (`503 busy`), all checked before the body is read.
- `GET /healthz`: Fly's health check. The machine stops when idle and wakes on
  the next request in about a second; the signup page should call this on load
  so that happens before anyone presses Join.

## Sending email

All mail goes through Resend (`resendMailer` in `src/confirmations.ts`), from `hello@mail.nekkoagent.com`. Without `RESEND_API_KEY` nothing is sent.

| Kind | Use | Consent |
| --- | --- | --- |
| Signup confirmation | `sendConfirmation` (`src/confirmations.ts`) | Asked for; has an unsubscribe link |
| Account and billing events | `sendLifecycleEmail` (`src/emails/index.ts`) | Transactional |
| Anything else one person did or asked for | `sendTransactional` (`src/emails/index.ts`) | Transactional |
| Marketing | Newsletters in the team dashboard (`/v1/staff/newsletters`) | `signups.marketing_opt_in` or `users.marketing_consent`, checked again at each send |

```ts
await sendTransactional(db, mailer, {
  to, userId, kind: "export_ready", key: exportId, // one email per (kind, key), ever
  subject: "Your export is ready",
  html: htmlLayout(body, settings), text: textLayout(plain, settings),
}); // "sent" | "duplicate" | "suppressed" | "off"; throws when the send fails
```

`NEKKO_POSTAL_ADDRESS` is the address in the footer of newsletters and lifecycle emails. Newsletters need a team dashboard admin, and nothing adds the first one: after they have signed in once, run
`insert into staff_members (user_id, role) select id, 'admin' from users where lower(email) = lower('…') and email_verified;`

## Logs and alerts

Request log lines hold method, path (never the query string), status and
timing: no client IP, port or host, so the tokens in confirm and unsubscribe
links stay out of Fly's logs (`LOG_SERIALIZERS` in `src/server.ts`). Rate
limits count IPs in memory only (`src/client-ip.ts`): on Fly the address comes from
`Fly-Client-IP`, and an IPv6 /64 counts as one client.

With `ALERT_EMAIL` set (and `RESEND_API_KEY`), a 5xx answer or a failed
background job emails that address, at most once per 15 minutes, naming only
the route or job (`src/alerts.ts`). What to do next:
[the privacy incident runbook](../../docs/runbooks/privacy-incident.md).

```bash
fly secrets set ALERT_EMAIL='<who gets alerts>'
```

## Database

`migrations/NNNN_*.sql` run in order on every start, inside one transaction under an advisory lock, recorded in
`schema_migrations`.

- `signups`: one row per email per list (`unique (list, lower(email))`), status
  `pending → invited → joined` or `unsubscribed`, optional `user_id`.
- `users`: the long-term account record (`unique lower(email)`); a signup that
  gets let in becomes a user. `plan` is `free`, `pro` or `team`; `auth_subject`
  is the Supabase user id (migration `0003`). First sign-in creates the user, or
  links the beta signup's user with the same email.
- `api_tokens`, `sync_devices`, `sync_keyrings`, `sync_key_wraps`,
  `sync_objects`, `sync_usage`: encrypted sync (migration `0002`).
- `sync_blobs`, `sync_blob_refs`, `sync_blob_deletes` (migration `0032`): sealed-file storage for Library blobs (issue #4434). `sync_blobs` tracks each upload's state, size and reservation; `sync_blob_refs` links a completed blob to the sync revision that named it; `sync_blob_deletes` is a retry queue for async store deletions (exponential backoff, 5 attempts). `sync_usage` gains `blob_bytes` (committed sealed files) and `reserved_bytes` (in-progress uploads); both count toward the 25 GB quota.
- `donations`: sealed opt-in samples, with no user, device or IP column.
- `plugin_install_counts`: a total per plugin (migration `0041`), nothing about
  who. `plugin_install_receipts`: the random ids of the last 7 days' installs,
  without the plugin's name.
- `feedback`: Send feedback notes (migration `0005`), with no user, device or
  IP column and only the day each arrived. Read them with
  `select received_on, message, app_info from feedback order by received_on desc`.
- `feedback_screenshots`: a note's screenshots (migration `0013`), cleaned of
  metadata, with no file name; deleted with the note and 90 days after it
  arrived (`purgeFeedbackScreenshots`). Read them with
  `select position, type, encode(data, 'base64') from feedback_screenshots where feedback_id = $1 order by position`
  and decode the base64 locally.
- `cloud_machines`: one row per Nekko Cloud machine (migration `0006`): region,
  size, state, the hosting provider's machine id, the relay room, the hashes of
  the pairing key and of the relay access token, the scope, hours used.
- `machine_usage`: machine seconds per account per month (migration `0007`).
- `fleet_computers`: opt-in encrypted user-owned computer advertisements, their
  publishing device/token, epoch, revision and presence timestamp (migration
  `0014`). No model names, connection coordinates or secrets in plaintext.
  Revocation, sync deletion and account deletion remove the corresponding rows;
  withdrawal retains a hidden revision guard.
- `orgs`, `org_members`, `org_invites`, `org_fleet_computers` (migration `0015`):
  organizations, their roster with roles, invites addressed to a lower-cased email
  (14 days), and sealed computer descriptors per org (publishing device, user and
  token, org key epoch, revision, presence). `orgs.key_id` is only the epoch
  number. Removing a member, revoking a device, `DELETE /v1/sync` and account
  deletion remove the matching computers; account deletion also deletes orgs the
  account alone owns.
- `signups.marketing_opt_in`, `signups.policy_version` (migration `0011`):
  marketing consent apart from the beta, and the policy version agreed to.
- `pending_auth_deletions` (migration `0012`): Supabase users still to delete
  after their account was deleted here; only the Supabase user id.
- `users.stripe_customer_id`, `users.email_verified`, `feature_flags` (migration
  `0016`): the Stripe customer behind a paid plan, whether the address was ever
  proven at sign-in, and the switches for unreleased features (no row means off;
  who switched it last, cleared when that account is deleted).
- `users.setup_answers` (migration `0035`): the app's setup answers, so signing in
  on a new computer skips the questions. Only the fields in `SETUP_FIELDS`.

## Sign-in: Supabase Auth

Supabase is used for identity only (no Supabase database tables). In the
Supabase project:

1. **Authentication → Providers → Email**: on, with *Confirm email* on. In
   **Email Templates → Magic Link**, put the code in the message (`{{ .Token }}`):
   the apps ask for the 6-digit code rather than following a link.
2. **Providers → Apple, GitHub, Google**: on, each with its client id and secret.
3. **URL Configuration → Redirect URLs**: add `http://127.0.0.1:*/callback`
   (the desktop's loopback listener picks a free port) and
   `nekko-agent://cloud-callback` (the iPhone).
4. **JWT signing keys**: the default asymmetric keys need nothing more here;
   the service verifies tokens against the project's JWKS. A project still on
   the legacy HS256 secret also sets `SUPABASE_JWT_SECRET`.

Then on the service:

```bash
fly secrets set SUPABASE_URL='https://<project>.supabase.co' SUPABASE_ANON_KEY='<anon or publishable key>'
```

Without both, the `/v1/auth/*` routes answer 503 and the apps say sign-in isn't switched on.

Account deletion also removes the Supabase Auth user, which needs the
project's **service-role key** (Project Settings → API keys; server-side only,
never in an app):

```bash
fly secrets set SUPABASE_SERVICE_ROLE_KEY='<service_role or secret key>'
```

Without it, deleted accounts' Supabase users wait in `pending_auth_deletions`
and are deleted on the first hourly run after the key is set.

### Invite-only: the account gate

To switch Nekko Cloud on for Nekko Labs accounts only (issue #2932), set before the Supabase secrets:

```bash
fly secrets set NEKKO_ACCOUNTS_ALLOWED_DOMAINS='nekkolabs.com'   # and/or NEKKO_ACCOUNTS_ALLOWED_EMAILS='a@x.com,b@y.com'
```

Comma-separated, case-insensitive; with either set, only an account whose **proven** email (an emailed code or link, or Supabase's confirmed-email record; never editable user metadata) is on the list gets in:

- `POST /v1/auth/session` answers `403 {"error":"account-not-available"}` for anyone else and creates no user, signup link or token.
- Every bearer-token route (`authenticate` in `src/auth.ts`) answers 401 for a token whose account is not allowed, so narrowing the list cuts off tokens already issued. The email comes from the existing token lookup: no extra query.
- A domain matches exactly: `nekkolabs.com` does not admit `x@mail.nekkolabs.com` or `x@evilnekkolabs.com`.
- Left open on purpose: `/healthz`, `/v1/signups` (and confirm/unsubscribe), `/v1/feedback`, `/v1/plugins/installs` and `/v1/plugins/counts`, `/v1/donations`, the Stripe webhook and `/v1/auth/config`. None is tied to a Nekko Cloud account, and Fly and Stripe need to reach two of them.
- Unrelated to `NEKKO_STAFF_EMAILS` (who sees unreleased features), but staff accounts should be inside the gate.
- Unset: everyone with a proven email may sign in, as before. Remove the variables to open Nekko Cloud up.

`npm run dev:local` honors the same variables.

Setting a plan by hand (Enterprise, stored as `team`, or before billing is on): `update users set plan = 'pro' where lower(email) = lower('…');`

## Nekko Cloud Relay

Off until the service has a signing key, and hidden even then until a team account
turns the `cloud-relay` switch on (decision 0116). Pro and Team accounts then get
relay tickets from `POST /v1/relay/ticket`; Free gets 402.

```bash
# An Ed25519 key pair; the private key goes only into Fly secrets.
openssl genpkey -algorithm ed25519 -out relay-ticket.pem
fly secrets set NEKKO_RELAY_SIGNING_KEY="$(cat relay-ticket.pem)" NEKKO_RELAY_URL='wss://nekko-agent-relay.fly.dev'
# Its public half, as the relay takes it (32 bytes, base64url):
openssl pkey -in relay-ticket.pem -pubout -outform DER | tail -c 32 | base64 | tr '+/' '-_' | tr -d '='
rm relay-ticket.pem
```

Set that public key on the relay as `NEKKO_RELAY_TICKET_KEY`.

**Fleet presence from the relay** (optional, `src/relay-presence.ts`). With
`NEKKO_RELAY_PRESENCE_URL` (the relay's base URL; `https`, or `http` only for
`localhost`, `.internal` and `.flycast`, e.g. `http://nekko-relay.internal:8080`)
and `NEKKO_RELAY_PRESENCE_SECRET` (the same value as the relay's
`NEKKO_RELAY_PRESENCE_SECRET`) set, the fleet lists (`GET /v1/fleet`,
`GET /v1/orgs/:id/fleet`) also report a computer online when the relay has its
device online. The API calls `GET /presence?acct=<hash>&acct=...` with
`authorization: Bearer <secret>` once per list read for the accounts shown
(answers are kept 5 s), never per heartbeat. A relay that is down, slow (1.5 s)
or answers badly changes nothing: the memory lease alone decides. Unset (or
only one of the two set, which logs a warning) is the behaviour without it.
```bash
fly secrets set NEKKO_RELAY_PRESENCE_URL='http://nekko-relay.internal:8080' NEKKO_RELAY_PRESENCE_SECRET="$(openssl rand -base64 32)"
```

## Billing: Stripe

Off until all of this is done, and hidden even then until a team account turns
the `billing` switch on.

1. In Stripe (test mode first): a product **Nekko Cloud Pro** with a monthly
   recurring price. Copy the price id (`price_…`).
2. **Settings > Billing > Customer portal**: allow updating the payment method,
   viewing invoices and cancelling. Leave plan switching off (one plan for now).
3. **Developers > Webhooks**: an endpoint at `<PUBLIC_URL>/v1/billing/webhook` for
   `checkout.session.completed` and `customer.subscription.created`, `.updated`,
   `.deleted`. Copy its signing secret (`whsec_…`).
4. On the service:

```bash
fly secrets set STRIPE_SECRET_KEY='sk_…' STRIPE_WEBHOOK_SECRET='whsec_…' STRIPE_PRICE_PRO='price_…'
```

Then sign in to Nekko Cloud in the app with a team email, set billing to **Team**
under Settings > Nekko Cloud, and try a checkout with Stripe's test card. Set it to
**On** to launch; **Off** hides it again (subscriptions keep running).

Account deletion deletes the Stripe customer first, which cancels the subscription;
if Stripe can't be reached the deletion answers 502 `billing-teardown-failed` and
deletes nothing.

## Sealed-file storage (Library blobs up to 2 GB)

Off unless `NEKKO_BLOB_STORE_DIR` is set (all blob routes answer `503` without it; inline limits stay at today's values). When set, the service uses `FolderBlobStore`, which writes sealed parts as files under that directory and signs short-lived upload and download URLs with an in-process HMAC key. This is the development and test store; it runs the full upload/download flow with no external dependencies.

```bash
NEKKO_BLOB_STORE_DIR=/tmp/nekko-blobs npm run dev:local
```

A paid plan and the `library-cloud` feature flag are both required to upload blobs. With the store configured, Pro and Enterprise accounts get 25 GB of combined storage (inline records + sealed files); the quota check includes both.

For production, the `BlobStore` interface (`src/blob-store.ts`) is a drop-in point for an S3-compatible store. The vendor is not yet chosen: a future migration will add a secret and an implementation once it is approved. Set `NEKKO_BLOB_STORE_DIR` only for local development and testing.

## Local dev stack

`npm run dev:local` runs the whole service on `http://127.0.0.1:4330` with
Postgres in memory (PGlite; `DEV_DATA_DIR` keeps it in a folder) and a stand-in
for Supabase Auth on the same port: email codes are printed to the console
(`DEV_CODE=123456` fixes them), and Apple, GitHub and Google sign in at once as
`<provider>-dev@example.com`. New accounts start on `DEV_PLAN` (default `pro`).
Emails are printed to the console, newsletters included (`NEKKO_ADMIN_EMAILS=you@example.com`
makes that account a dashboard admin); with `RESEND_API_KEY` set they really go out,
so sign up `delivered@resend.dev` or your own address.
Point the desktop at it with `NEKKO_CLOUD_URL=http://127.0.0.1:4330`, the
iPhone (debug builds) with the `-cloudAPI http://…` launch argument, and the
engine's end-to-end test with
`NEKKO_CLOUD_ITEST_URL=http://127.0.0.1:4330 cargo test -p nekko-cloud --test live`.

## Hypergate bridge

Serves Hypergate's remote connector on `mcp.hypergate.app` (the Macs' bridge
sockets, OAuth, `/mcp`, the favicon). See
[spec/platform/hypergate-bridge.md](../../spec/platform/hypergate-bridge.md).
Off until `HYPERGATE_OAUTH_SECRET` is set; with it unset nothing answers on that host.

| Variable | Meaning |
| --- | --- |
| `HYPERGATE_OAUTH_SECRET` | Signs the sign-in state of the OAuth pages. At least 32 bytes. Philip generates it; agents never handle the value. |
| `HYPERGATE_MCP_BASE_URL` | Public origin, default `https://mcp.hypergate.app`. An invalid URL fails at boot. |
| `HYPERGATE_MCP_HOST` | Host header the routes answer on, port included. Default: the host of the base URL. |

Deploy steps (Philip runs them):

1. `fly secrets set HYPERGATE_OAUTH_SECRET=$(openssl rand -base64 32)`
2. `fly certs add mcp.hypergate.app -a nekko-agent-api`
3. Philip adds the DNS record that `fly certs show` asks for, at the `hypergate.app` DNS host.
4. `fly deploy`
5. Check `https://www.google.com/s2/favicons?domain=mcp.hypergate.app&sz=64` over the following days (Claude's connector icon is Google's indexed favicon for the host).

## Database: Neon recommended

Any recent Postgres works, but production runs on [Neon](https://neon.tech) and it
is what we recommend for anyone running their own copy of this service. It
scales to zero like the Fly machine, so an idle deployment costs nothing, and
its branches give each environment its own database.

1. Create a Neon project in `aws-us-east-1` (next to `iad` in `fly.toml`), or
   with the CLI: `npm i -g neonctl && neonctl auth && neonctl projects create --name nekko-agent-api`.
2. Copy the **pooled** connection string (host contains `-pooler`) with
   `sslmode=require`: `neonctl connection-string --pooled`.
3. Set it as `DATABASE_URL` (see Deploy below). Migrations run on start, so
   there is nothing else to set up.
4. Optional: a branch per environment (`neonctl branches create --name staging`)
   for a staging deploy or for trying a migration against a copy of production.

Backups, and getting data back: [the runbook](../../docs/runbooks/database-backup-and-restore.md).

The service is the only part of Nekko Agent that needs a database; the app,
the Local Web UI and the relay run without one. See
[Architecture: where data lives](../../docs/hub/architecture.md#where-data-lives).

## Run it

```bash
npm ci
npm test            # PGlite in memory, no database needed
DATABASE_URL=postgres://... npm run build && npm start
```

## Deploy (Fly.io)

From `apps/nekko-agent-api`, logged in with `fly auth login`:

```bash
fly apps create nekko-agent-api --org <org>
fly secrets set DATABASE_URL='<Neon pooled connection string, sslmode=require>'
fly deploy --ha=false
```

`--ha=false` keeps the first deploy to one machine (Fly makes two by default); add the
second on purpose, see "Two machines". Neon's project
should be in `aws-us-east-1`, next to the `iad` region in `fly.toml`.

### From GitHub Actions

`.github/workflows/deploy-cloud.yml` deploys without a laptop. It runs only
when dispatched by hand from `main` (Actions > Deploy cloud > Run workflow, pick
`api` or `relay`), then waits until a `nekkolabs-devs` member approves it on the
run page.

Setup (done 2026-12-17, issue #5145):

1. Repo Settings > Environments > `Production`: required reviewer
   `nekkolabs-devs`, deployment branches limited to `main`.
2. One deploy token per app, as environment secrets (never repo secrets). A
   deploy token covers one app, so a leaked one can't touch the org's other
   apps; don't swap in an org token. The pipe keeps the value off screen:

   ```bash
   fly tokens create deploy -a nekko-agent-api -n github-deploy-cloud | tr -d '\n' | gh secret set FLY_API_TOKEN --env Production -R nekko-labs/nekko-agent
   fly tokens create deploy -a nekko-agent-relay -n github-deploy-cloud | tr -d '\n' | gh secret set FLY_RELAY_DEPLOY_TOKEN --env Production -R nekko-labs/nekko-agent
   ```

   Run the same line again to replace a token, then revoke the old one
   (`fly tokens list -a <app>`, `fly tokens revoke <id>`).
3. The Fly apps and their secrets come first (above); the workflow only runs
   `flyctl deploy`.

## Memory

The API runs on one small machine (`fly.toml`: `shared-cpu-1x`, 512 MB, about
462 MB usable), so two things keep it inside that (issue #3342). It ran on
256 MB (210 MB usable) until 2026-11-30, when it ran out of room twice in an
hour and the whole VM stalled (issue #3765); don't go back below 512 MB.

**The heap cap follows the machine.** The Dockerfile starts the API with
`start.sh`, never `node` directly. At every start it reads `MemTotal` from
`/proc/meminfo` and caps V8's whole heap at `NODE_HEAP_PERCENT` of it (default
50): the old space gets that share less the young generation, whose semi-space
is pinned at 8 MB. Node's own default ignores the machine (259 MB on the
210 MB machine), so V8 never collected hard enough and the kernel killed or
stalled the process. Scaling the machine (`fly scale memory 512`) moves the cap
with no change here. To change the share, set an env var (an `[env]` line in
`fly.toml` or `fly secrets set NODE_HEAP_PERCENT=60`).

| Machine | `start.sh` flags | V8 heap limit (Node 22) |
|---|---|---|
| 256 MB (209 MB usable) | `--max-old-space-size=80 --max-semi-space-size=8` | 104 MB |
| 512 MB (462 MB usable) | `--max-old-space-size=207 --max-semi-space-size=8` | 231 MB |
| 1 GB (957 MB usable) | `--max-old-space-size=454 --max-semi-space-size=8` | 478 MB |

**Big requests queue for memory** (`src/memory-gate.ts`). A request whose body
is over 64 KB, and every sync pull page or single blob it sends back, first
takes an estimate of its peak memory from a budget: the machine's memory less
112 MB for the idle process (about 350 MB on the 512 MB machine), so it too
follows `fly scale memory`. The estimates are measured: a push body peaks at
about 3 times its size, a page of stored blobs at about 7 times. When the
budget is spent, requests wait in order (an upload's body stays in the socket
until its turn); one bigger than the whole budget runs alone. A request that
waits over 20 s, or finds 64 already waiting, gets 503 `busy` with
`Retry-After: 5`, which the desktop and iPhone apps retry on their own.

The line is first in, first out, except that a request of at most 2 MB that
fits in the room left goes ahead of a waiting big one (until that one has
waited half the limit), so a small page never sits behind a 16 MB one. The
declared `Content-Length` is only the client's word: a request that declares
more than its route's body limit is not queued at all (Fastify answers 413
without reading it), and the weight never exceeds the limit. Sync pushes and
share uploads take their room after the caller is authenticated and past the
rate limit, so an anonymous request never holds any. A client that hangs up
does not give its room back while the handler is still building the answer
(the work and its memory are still there); the handler stops at its next check
and the room is released then. A request whose client left while it queued is
answered 499 (never logged as an error).

**Database connections** (`src/db.ts`): the pool has an `error` listener (Neon
drops idle connections; an unhandled pool error would end the process), TCP
keep-alive, a client-side `query_timeout`, and every transaction starts with
`set local statement_timeout = 30000` (Neon's pooler refuses startup options,
so it cannot be set per connection). A connection whose rollback failed is
destroyed, not reused. The service listens as soon as migrations are applied;
the purge and retry jobs run afterwards in the background.

Every start logs both numbers, for example
`memory: machine 462 MB, heap limit 231 MB (50%), request budget 350 MB`. If
the heap limit is over 75% of the machine (the cap was lost, say a Dockerfile
that runs `node` directly), it also logs a warning and sends the error alert.
After a deploy or a `fly scale`, check that line in `fly logs`.

**Load probe** (`npm run probe:load`, `src/dev/load-probe.ts`): the real server on
in-memory Postgres, with concurrent pushes through a small budget, a big pull
that the client abandons and retries, and a request declaring a huge
`Content-Length`; it exits 1 when one fails. `node --expose-gc
dist/dev/load-probe.js --measure` prints peak RSS for one pull page and push
latency at 50 and 200 objects (PGlite has no network round trip, so latencies
understate Neon's).

## Liveness

The machine never stops on its own (`fly.toml`: `auto_stop_machines = "off"`,
`min_machines_running = 1`): the machine sweeps run on timers in this process.

Fly's health check (`GET /healthz` every 10s) only takes a failing machine out
of routing. It never restarts it, and the restart policy (`on-failure`) fires
only when the process exits. On 2026-11-30 the process wedged near its heap cap:
pulls slowed from 2s to 5s, then nothing answered, the check went critical, and
every request got a 503 from Fly's proxy until the machine was restarted by hand.

So `src/watchdog.ts` runs a worker thread that asks `/healthz` on
`127.0.0.1` every 15s (10s timeout), starting 60s after boot. After 4 misses in
a row it writes `watchdog: /healthz failed 4 times in a row; killing the
process so Fly restarts it` to stderr and kills the process with SIGKILL; the
restart policy starts it again. A wedge costs about a minute and a half instead
of an outage. The worker has its own event loop, so a blocked main thread can't
stop it. `NEKKO_WATCHDOG=0` turns it off. `/healthz` isn't logged, so neither
probe fills the request log.

To look for a watchdog restart: `fly logs -a nekko-agent-api | grep watchdog`,
and `fly machine status <id> -d` lists the exit in its events.

## Two machines

Live editing rooms, fleet presence and the Hypergate bridge live in one process's
memory, and the scheduled jobs must run once. So with two machines one leads and the
other stands by (`src/leader.ts`):

- The leader holds a 30 s lease in Postgres (`api_leader`), renewed every 5 s.
- The standby passes every request but `/healthz` to the leader over Fly's private
  network, and hands sockets over with `fly-replay`.
- When the leader stops, it gives the lease up and the standby takes over within
  about 5 s. When it dies, the standby takes over once the lease lapses, within
  about 35 s. Until then callers get a 503 with `retry-after: 2`.
- After a deploy or an outage the standby may lead. A machine in the primary region asks for the
  work back once it has run for a minute, so there is a second hand-over of a few seconds.
- A machine takes no requests until it knows who leads. A standby that can't connect to
  the leader asks Fly's proxy to take the request there instead.
- A leader that finds another machine leading exits, and Fly starts it as the standby.

This is for uptime. It adds no capacity, and it does not help when the database is down.
One machine alone always leads, so nothing changes until a second is added:

```bash
fly machine clone <id> --region sjc -a nekko-agent-api
```

Everything a request does is a round trip to Neon in `us-east-1`, so a standby
that takes over far from it answers more slowly until the first region is back.

To see who leads: `select * from api_leader`.

## Cost

Fly has no spending cap or billing alert; usage past the credits is billed to
the card. So `fly.toml` holds the ceiling instead: one `shared-cpu-1x` 512 MB
machine, never auto-stopped (README "Liveness"), no autoscaler, no volume, and the shared IPv4
(do not `fly ips allocate-v4`, a dedicated one is $2/month). Always on, that is
about $3.20/month plus bandwidth, and a standby ("Two machines") costs about the same again. For a hard $100 stop, put Fly on a card with a
$100 monthly limit.

## API availability and recovery (#6228)

For production use **Deploy cloud** on main (api). Do not use the bootstrap commands above for updates. The job captures the healthy digest, requires at least two passing machines, rolls one at a time, then checks the fleet and public liveness and database readiness. The watchdog uses only /healthz. A pool query gates startup. /readyz tests the local pool, not all dependencies or authenticated traffic.

If smoke fails, inspect the machine checks, connection pressure and migrations first. A shared database outage is not a reason to revert code. After confirming compatibility with the current schema and config, dispatch api again with the prior healthy sha256 digest from the run summary. Review the production approval. Recovery checks the digest and liveness (old images may lack readiness); verify account reads manually. Mixed or degraded fleets require operator intervention rather than replacing the surviving instance. No automatic migration reversal.

**Cloud API availability** probes from GitHub roughly every five minutes, with retries. Enable failure notifications for Actions. After the first successful release set repository variable CLOUD_READINESS_ENABLED=true and dispatch a check. Inspect run summaries for timestamps, response codes and latency. Scheduling can slip; this is not continuous coverage.

For 5xx history use: SELECT occurred_at, diagnostic FROM api_failures ORDER BY occurred_at DESC LIMIT 100;
Only route templates, status and operational context are retained. Cleanup runs hourly for rows older than 14 days. Writes retry every 15 seconds; each process buffers up to 500 records, so restarts or prolonged database outages can lose records. Fly logs and rate-limited email remain separate signals. Compare waiting, total and idle connections with provider limits before increasing the five-connection pool per process.
