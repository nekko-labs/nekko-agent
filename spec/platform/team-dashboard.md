---
title: Nekko Cloud internal team dashboard
area: platform
status: api-implemented
api_pr: nekko-cloud/team-dashboard-api
---

# Nekko Cloud internal team dashboard

Issue: [#4308](https://github.com/nekko-labs/nekko-agent/issues/4308). Decisions:
[0153](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0153-an-internal-team-dashboard-with-a-staff-only-user-directory.md).
API contract: [team-dashboard-api.md](team-dashboard-api.md).
Screen designs: [team-dashboard-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/team-dashboard-design.html).

## Intent

A password-protected section of `nekkoagent.com/admin` for the Nekko Labs team to
manage waitlist signups, beta users, feedback, outreach contacts and newsletters, with
push notifications to phone and desktop when new events arrive.

Staff in Japan routinely view EU personal data as part of support operations. Japan
holds an EU adequacy decision (and UK recognition), so the transfer is lawful without
additional safeguards; the privacy policy names it.

No tracking or analytics are loaded on `/admin`: the page carries no third-party scripts
and reports no usage. Every view of a person's record and every action is audit-logged.

## Who can use it

**Staff** (`staff` role): any account whose email is on the NEKKO_STAFF_EMAILS list (or
the DB-backed `staff_members` table, whichever applies) and whose email was verified at
sign-in (Supabase proves it; `users.email_verified = true`). This is the existing
`isStaff()` check from `src/features.ts`.

**Admin** (`admin` role): a subset of staff. Admins may send newsletters, change global
notification defaults, and manage staff member roles. The first admin is set by the
database; all others are promoted by an existing admin via `PATCH /v1/staff/members/:id`.
Philip's account is seeded as admin.

One staff role at launch is intentional. The team is small and the distinction of
admin-only actions (newsletter sends, global defaults) is enough for now. Per-section
access restrictions are listed in each section below.

## Sections and acceptance criteria

### Sign-in

- A `nekkoagent.com/admin` page that shows the same OTP sign-in flow as `/account`.
- After OTP verification, the API checks `isStaff()`. A non-staff account sees a
  "Not available" page (no dashboard content visible, no error that exposes internals).
- Bearer token stored in `sessionStorage` only (not `localStorage`, not a cookie),
  matching the console's approach. Token is a Nekko Cloud session token (`nk_...`).
- Strict CSP (see Privacy and security boundaries).
- `noindex, nofollow` meta tag and `X-Robots-Tag` header.
- No redirect to `/admin` after a failed sign-in elsewhere: the path must be typed.

### Overview

Counts and trends at the top of the dashboard.

| Metric | Today | 7 days | 30 days |
|---|---|---|---|
| Waitlist signups (confirmed) | N | N | N |
| Beta accounts created | N | N | N |
| Feedback messages received | N | N | N |
| Privacy cases filed | N | N | N |

Trend arrow (up/down/flat) compared to the previous period of the same length. The
count in the top-left of each tile is the most recent period.

Acceptance criteria:
- Counts are correct against the database.
- Trend arrows use a 0% threshold: flat if equal, up if higher, down if lower.
- No personal data in this view: counts only.
- Privacy cases open (not closed) are shown separately from filed.

### Waitlist and signups

A table of rows from the `signups` table, `list = 'beta'` (or any other list once more
are added).

**Columns visible:** email (truncated), source (page path), confirmed (date or pending),
marketing consent (checkbox icon), status badge (pending / confirmed / invited / joined).

**Filtering:** by source (prefix), status, early-access tag, marketing_opt_in, list.
Free-text search matches the email prefix.

**Pagination:** cursor-based (cursor = last row's `created_at || id`), 50 rows per page.

**Selection:** checkboxes on each row. "Invite selected" button activates when at least
one row is checked.

**Invite selected:**
- Accepts a list of signup IDs (must be in `confirmed` status).
- Sets `signups.status = 'invited'` and `signups.invited_at = now()`.
- Adds each email to `invite_allow_list` (new DB table, see API contract).
- Sends the invite email via Resend (the same layout as the confirmation email, different
  copy: "You're invited to join the Nekko Agent beta.").
- Returns `{invited: N, skipped: N}` (skipped = already invited or not confirmed).
- Audit-logged with the list of email addresses (hashed in the log, not plain text).

**Export CSV:** `GET /v1/staff/signups/csv`. Only rows with `marketing_opt_in = true`
OR `status IN ('invited', 'joined')` are included (explicitly consented or already in).
CSV columns: email, name, status, source, confirmed_at, invited_at, created_at.
An audit entry is written for every export.

Acceptance criteria:
- An unconfirmed signup cannot be invited (button disabled or error).
- Exporting CSV writes an audit log entry.
- The CSV never includes rows with `status = 'pending'` and `marketing_opt_in = false`.
- A cell that starts like a formula (`=`, `+`, `-`, `@`, tab) gets a leading `'`, so a spreadsheet shows it as text.
- Invite is idempotent: re-inviting an already-invited address is a no-op (skipped).

### Users

Minimal view of `users` rows with verified accounts.

**Columns visible:** email, plan badge (free / trial / pro / team), created date, last
seen (last session token used), device count, country (if known from last sign-in; ISO
3166-1 alpha-2 code stored in `users.last_country`).

**Actions available:** Resend invite (if `signups.status = 'invited'` for this email).
No destructive actions at launch.

**What is never shown:** chat transcripts, synced Library content, machine content,
private keys, support codes. No impersonation. No sign-in-as.

**Detail view (staff):** a drawer or sub-page with the user's basic fields plus a
read-only audit trail of staff views and actions on this record (shown to the viewing
staff member only; they see their own audit entries for this user, not other staff
members' entries).

Acceptance criteria:
- Viewing a user detail page writes an audit log entry with `action='view_user'`,
  `target_kind='user'`, `target_id=<user_id>`.
- No field in the response or the page renders any synced or chat data.
- `last_country` is omitted from the response if null.
- Resend invite is only shown when `signups.status = 'invited'` for the user's email.

### Feedback inbox

Wraps the existing anonymous `feedback` table with a triage layer.

**List columns:** received date, app badge (desktop / web / ios / android), status badge
(new / triaged / replied / closed), assignee (staff avatar or "Unassigned"), first 60
characters of message.

**Filtering:** by status, assignee (self / unassigned / any). Cursor pagination, 50/page.

**Detail drawer:**
- Full message text.
- App info (version, OS, arch) if present.
- Screenshots: shown as thumbnails. Clicking a thumbnail opens a short-lived signed URL
  (5-minute expiry, HMAC-SHA256 of `feedback_id + position + expiry_unix`, served by the
  API itself since screenshots are stored as `bytea`). The signed URL is never embedded
  in a page that caches.
- Internal notes (staff-only text, not sent to the person).
- Assignee selector.
- Status selector.
- Reply form: staff enters the recipient email (not pre-filled from submission; the
  person's email is not stored in `feedback`), subject, and body. Sent from
  `hello@mail.nekkoagent.com` via Resend; answers go to `hello@nekkoagent.com`. Once the
  email is accepted, the reply is logged to `feedback_replies` and status advances to
  `replied`. If it fails, staff see an error and nothing is logged.

Acceptance criteria:
- Screenshot URLs expire in at most 5 minutes; a URL older than 5 minutes returns 403.
- Opening a screenshot URL is not logged (the signed URL is stateless).
- Reply email is never sent to an empty or invalid address.
- Setting status or assignee writes an audit log entry.
- Screenshots are not served to unauthenticated callers or non-staff.

### Outreach

A lightweight contact-tracking table for creators, press, partners and customers the team
wants to follow up with.

**List columns:** name, email, type badge (creator / press / partner / customer), status
(active / paused / done), last contact date, next step (truncated).

**Detail:** name, email, type, status, notes (Markdown), last_contact_at, next_step,
created_by, created_at, updated_at. Full edit.

**Import CSV:** `POST /v1/staff/outreach/contacts/import`. Body is `multipart/form-data`
with a `file` field (CSV). Expected columns: `name`, `email`, `type`, `notes`. Unknown
columns are silently dropped. Invalid rows are reported but do not block the import of
valid ones. Max 1,000 rows per import.

Acceptance criteria:
- Duplicate email (same type) is a conflict; the import returns which rows were skipped.
- Notes field accepts and stores Markdown; it is escaped before rendering.
- No personal data in the outreach table is included in account exports or erasure
  requests (this table is staff-managed, not user-submitted; noted in the privacy policy).

### Newsletters

Draft, preview and send email newsletters to opted-in recipients.

**Who may send:** `admin` role only. Staff may draft and preview; they may not send or
schedule.

**Audience:** signups WHERE `marketing_opt_in = true` AND `status IN ('confirmed',
'invited', 'joined')` AND NOT suppressed (i.e., `emailHash(email)` NOT in
`email_suppressions`) UNION users WHERE `marketing_consent = true` AND
`closed_at IS NULL` AND NOT suppressed. Deduplication by lower(email). The count is
shown before sending and is an estimate (signups may be purged between count and send).

**Draft fields:** subject, body (Markdown). Preview renders Markdown to the same HTML
layout as the confirmation email (Nekko branding, unsubscribe link).

**Test send:** sends to the caller's own account email. Does not write to the queue.

**Send:** creates `newsletter_send_items` rows for the full audience at the moment of
send. A background worker processes the queue in batches of 50/minute (Resend's
recommended bulk rate). Each item has an idempotency key (SHA-256 of `send_id` hex +
lower(email)) so a retry never double-delivers.

**Schedule:** a `scheduled_at` timestamp may be provided; the worker picks it up after
that time. Scheduled sends may be cancelled before the worker starts them.

**Progress:** `GET /v1/staff/newsletters/:id` returns `total_count`, `sent_count`,
`failed_count`, `status`. The UI polls every 10 seconds while status is `sending`.

**Required headers on every send:** `List-Unsubscribe: <url>`,
`List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058). Every email body has a
visible unsubscribe link and the postal address: "Nekko Labs LLC · PO Box (TBD) ·
hello@nekkoagent.com". Philip confirms the postal address before the first send.

**Unsubscribe token:** reuses `signups.unsubscribe_token` for signup-based recipients. A
user-based recipient (users table) gets a newsletter-specific token stored in
`newsletter_unsubscribe_tokens (email_hash, token, used_at)`. Clicking unsubscribe sets
`users.marketing_consent = false` and records to `email_suppressions` if they want no
further contact.

Acceptance criteria:
- A non-admin staff member sees Send and Schedule as disabled.
- Sending to a suppressed address is never attempted; the item is marked `skipped`.
- Each item is sent at most once (idempotency key enforced by DB unique constraint).
- The unsubscribe link works with one click (RFC 8058 one-click POST supported).
- Gmail / Yahoo bulk-sender rules: `From` domain has DKIM, SPF and DMARC; messages have
  an easy unsubscribe; list-unsubscribe headers present. Resend handles DKIM/SPF/DMARC
  for `mail.nekkoagent.com`; the headers and link are our responsibility.
- A newsletter send writes one audit log entry at start and one on finish.

### Notifications

Per-staff and per-device settings for push notifications and email digest.

**Channels:**
- **Web Push** to each registered device (browser or PWA). The service worker at
  `/admin/sw.js` handles `push` events and shows the notification via
  `showNotification()`. iOS requires the PWA to be added to the Home Screen (iOS 16.4+)
  before push works; the settings page shows this instruction when the iOS user agent
  is detected and no push subscription exists.
- **Email digest** (daily, 06:00 JST / 21:00 UTC previous day): one email listing the
  events of the past 24 hours. Only sent if there were events and the staff member has
  `email_digest = true`.

**Events a staff member can toggle:**

| Event key | Fires when |
|---|---|
| `waitlist_signup` | A new signup row with `status = 'confirmed'` is created |
| `account_created` | A new `users` row is created (beta account) |
| `feedback_received` | A new `feedback` row is created |
| `privacy_case_filed` | A new `privacy_cases` row is created |
| `newsletter_finished` | A `newsletter_sends` row transitions to `sent` or `failed` |

Events are batched before push delivery: if three waitlist signups arrive within 60
seconds of each other, one push is sent: "3 new waitlist signups". The batch window is
60 seconds.

**Admin-only global defaults:** an admin may change the default toggle values for new
staff members. Existing staff members keep their own preferences.

Acceptance criteria:
- Toggling a push event stores the preference server-side; it survives browser refresh.
- "Enable notifications on this device" calls `Notification.requestPermission()` and
  then `pushManager.subscribe()` with the server's VAPID public key.
- Disabling notifications on a device deletes the subscription from the server.
- Push payloads contain no personal data (counts only, or "new X received", never
  names or emails). The `url` field points to the relevant dashboard section.
- An iOS device without a Home Screen shortcut sees an inline instruction with the
  Safari share icon and "Add to Home Screen".

### Audit log

Every staff action on a person's data is logged and kept for 1 year.

**Logged events:** `view_user`, `export_signups`, `send_invite`, `reply_feedback`,
`set_feedback_status`, `newsletter_send`, `newsletter_schedule`, `newsletter_cancel`,
`view_privacy_case`, `update_privacy_case`, `setting_change`, `view_audit_log`.

**Columns:** timestamp, actor (staff email), action, target_kind, target_id (omitted for
bulk actions), detail (JSON; for `export_signups` includes row count; for personal data
views includes hashed email, never plain-text email).

**Access:** any staff member may read the audit log. The log itself writes an entry when
a staff member opens the audit log view.

**Retention:** rows older than 1 year are deleted by a scheduled job. The job runs daily.

Acceptance criteria:
- Every route that reads or writes personal data calls `writeAudit()` before returning.
- `actor_id` is always set (unauthenticated calls never reach staff routes).
- Bulk action entries record counts, not individual addresses.
- The audit log view is accessible at `/admin/audit`.

## Privacy and security boundaries

**Least privilege:** staff routes answer 404 (not 403) to non-staff, so the
existence of the section is not advertised. Admin-only routes answer 403 to non-admin
staff (the distinction between staff roles is acceptable to reveal at this level).

**Data access scope:** the user directory is minimal by design: email, plan, created, last
seen, devices count, country. Chat transcripts, synced content, Library files and machine
content are never accessible via any staff route. This is enforced at the route level
(explicit field selection, no wildcard `select *` on the users table).

**Staff in Japan / EU adequacy:** Japan has an EU adequacy decision
(EC decision of 23 January 2019, re-assessed 2024); the UK recognises it. Staff
accessing EU personal data from Japan requires no additional safeguard under GDPR Art. 45.
This should be named in the privacy policy under data transfers.

**No tracking on /admin:** the `/admin` path carries no analytics or telemetry scripts.
CSP blocks all external script sources.

**CSP for `/admin`:**
```
default-src 'none';
script-src 'self';
connect-src 'self' https://nekko-agent-api.fly.dev https://*.supabase.co;
img-src 'self' data: blob:;
style-src 'self' 'unsafe-inline';
font-src 'self';
frame-ancestors 'none';
form-action 'self'
```
`blob:` in `img-src` supports the screenshot viewer (the signed URL is fetched and
drawn to a blob URL client-side to avoid a redirect to the raw API).

**CSRF:** bearer token in the `Authorization` header (not a cookie) prevents CSRF
without a synchronizer token. This matches the console's existing approach.

**Rate limits:** all staff routes share a per-IP rate limit: 300 requests per minute.
Write routes (invite, reply, send) have a stricter 10 per minute limit per staff user.
Newsletter send is limited to 1 in-flight send per staff account at a time.

**Signed screenshot URLs:** HMAC-SHA256 of `feedback_id + ":" + position + ":" +
expiry_unix`, keyed on `SCREENSHOT_SIGNING_KEY` (a server secret). The API verifies
the signature and expiry before serving. Never cached.

**Invite emails** do not expose the existence of the admin dashboard. The email says
"You're invited to join the Nekko Agent beta" and links to `/account` (not `/admin`).

## Implemented vs planned status

All sections are **planned** as of 2026-12-07. Implementation order:
1. Migration 0030 (N2 agent): DB schema
2. API routes (N2 agent): all `/v1/staff/...` routes
3. Web UI (N3 agent): `/admin` page, all sections
4. Push notifications (N2 + N3): VAPID setup, service worker, prefs
5. Email digest (N2): scheduled job

Philip's step before first newsletter send: set postal address, confirm Resend DKIM for
`mail.nekkoagent.com`, generate VAPID keys and set `VAPID_PRIVATE_KEY` +
`VAPID_PUBLIC_KEY` + `VAPID_SUBJECT` env vars.
