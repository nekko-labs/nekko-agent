---
title: Nekko Cloud team dashboard API contract
area: platform
status: implemented
implemented_by: nekko-cloud/team-dashboard-api
migration: "0030"
---

# Nekko Cloud team dashboard API contract

Companion to [team-dashboard.md](team-dashboard.md). Every route in this file lives
under the existing staff gate (`isStaff()` from `src/features.ts`) unless noted.
Migration reserved: **0030** (N2 agent). Decision: [0153](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0153-an-internal-team-dashboard-with-a-staff-only-user-directory.md).

All routes:
- Require `Authorization: Bearer <nk_ token>` (same session token as the account console).
- Return `{"error":"unauthenticated"}` with 401 when the token is missing or expired.
- Return 404 when the caller is authenticated but not staff (masks the section's existence).
- Return `Cache-Control: no-store`.
- Write to `staff_audit_log` before returning, except polling routes (`/overview`,
  `GET /newsletters/:id` progress, `GET /push/vapid-public-key`) and list routes that
  do not touch personal data.

**Admin-only routes** (requires `staff_members.role = 'admin'`) return 403 to non-admin
staff: `{"error":"admin-required"}`.

## Overview

### `GET /v1/staff/overview`

**Role:** staff

**Response:**
```json
{
  "waitlistSignups": { "today": 3, "days7": 18, "days30": 72 },
  "accountsCreated": { "today": 1, "days7": 5, "days30": 21 },
  "feedbackOpen": 14,
  "privacyCasesOpen": 2,
  "trends": {
    "waitlistSignups": { "days7": "up", "days30": "up" },
    "accountsCreated": { "days7": "flat", "days30": "up" }
  }
}
```
Trend values: `"up" | "down" | "flat"`. Computed by comparing the current 7-day window
against the previous 7-day window (same for 30-day).

## Waitlist and signups

### `GET /v1/staff/signups`

**Role:** staff

**Query params:**
| Param | Type | Description |
|---|---|---|
| `cursor` | string? | Opaque cursor from previous response (`created_at:id`) |
| `limit` | number? | 1-100, default 50 |
| `list` | string? | Filter by list name, default `beta` |
| `status` | string? | `pending\|confirmed\|invited\|joined` |
| `marketing` | boolean? | `true` = only marketing_opt_in rows |
| `earlyAccess` | boolean? | `true` = only rows tagged `early_access = true` |
| `q` | string? | Email prefix filter (max 100 chars) |

**Response:**
```json
{
  "rows": [
    {
      "id": "uuid",
      "email": "user@example.com",
      "name": "Alex",
      "list": "beta",
      "status": "confirmed",
      "source": "/",
      "marketing_opt_in": true,
      "early_access": false,
      "confirmed_at": "2026-11-01T10:00:00Z",
      "invited_at": null,
      "created_at": "2026-11-01T09:55:00Z"
    }
  ],
  "nextCursor": "2026-11-01T09:55:00Z:uuid",
  "total": 342
}
```
`total` is an approximate count (uses `count(*)` without a heavy scan; acceptable for
display). `nextCursor` is null when there are no more rows.

### `GET /v1/staff/signups/csv`

**Role:** staff. Writes audit entry `export_signups`.

**Response:** `Content-Type: text/csv; charset=utf-8`,
`Content-Disposition: attachment; filename="nekko-signups-<date>.csv"`.

Columns: `email,name,status,source,marketing_opt_in,confirmed_at,invited_at,created_at`.

Only rows with `marketing_opt_in = true` OR `status IN ('invited', 'joined')`.

**Error codes:**
- 429: rate limit (10 exports per staff member per hour)

### `POST /v1/staff/signups/invite`

**Role:** staff. Writes audit entry `send_invite`.

**Request body:**
```json
{ "ids": ["uuid", "uuid"] }
```
Max 500 IDs per request.

**Response (200):**
```json
{ "invited": 3, "skipped": 1, "errors": [] }
```
`skipped` = already invited, joined, or not in `confirmed` status.
`errors` = array of `{id, reason}` for any invalid UUIDs.

**Side effects:**
1. `UPDATE signups SET status='invited', invited_at=now() WHERE id=ANY($1) AND status='confirmed'`
2. `INSERT INTO invite_allow_list (email) ... ON CONFLICT DO NOTHING` for each invited email.
3. Send invite email via Resend for each newly-invited address (queued, not synchronous).

**Error codes:**
- 400: `{"error":"no-ids"}` when `ids` is empty
- 400: `{"error":"too-many-ids"}` when more than 500
- 429: rate limit (10 per staff member per minute)

## Users

### `GET /v1/staff/users`

**Role:** staff

**Query params:**
| Param | Type | Description |
|---|---|---|
| `cursor` | string? | Opaque cursor |
| `limit` | number? | 1-100, default 50 |
| `plan` | string? | `free\|trial\|pro\|team` |
| `q` | string? | Email prefix filter |

**Response:**
```json
{
  "rows": [
    {
      "id": "uuid",
      "email": "user@example.com",
      "plan": "pro",
      "created_at": "2026-11-01T10:00:00Z",
      "last_seen_at": "2026-12-06T14:22:00Z",
      "devices_count": 2,
      "country": "JP"
    }
  ],
  "nextCursor": "cursor-string",
  "total": 87
}
```
`last_seen_at` is the `used_at` of the most recent session token for this user.
`country` is omitted when null.

### `GET /v1/staff/users/:id`

**Role:** staff. Writes audit entry `view_user`.

**Response:**
```json
{
  "id": "uuid",
  "email": "user@example.com",
  "plan": "pro",
  "created_at": "2026-11-01T10:00:00Z",
  "last_seen_at": "2026-12-06T14:22:00Z",
  "devices_count": 2,
  "country": "JP",
  "has_pending_invite": true,
  "audit": [
    {
      "action": "view_user",
      "actor": "staff@nekkolabs.com",
      "at": "2026-12-07T09:00:00Z"
    }
  ]
}
```
`audit` contains only entries for this user by the calling staff member (not all staff).
`has_pending_invite` is true when `signups.status = 'invited'` for this email.

**Error codes:**
- 404: user not found

### `POST /v1/staff/users/:id/resend-invite`

**Role:** staff. Writes audit entry `send_invite`.

Re-sends the invite email to the user's email address. Only valid when
`signups.status = 'invited'`.

**Response (200):** `{ "sent": true }`

**Error codes:**
- 409: `{"error":"not-invited"}` when no pending invite

## Feedback

### `GET /v1/staff/feedback`

**Role:** staff

**Query params:**
| Param | Type | Description |
|---|---|---|
| `cursor` | string? | Opaque cursor |
| `limit` | number? | 1-100, default 50 |
| `status` | string? | `new\|triaged\|replied\|closed` |
| `assignee` | string? | `me\|unassigned\|<user_id>` |

**Response:**
```json
{
  "rows": [
    {
      "id": "uuid",
      "received_on": "2026-12-06",
      "app": "desktop",
      "app_version": "1.4.0",
      "message_preview": "The model picker doesn't remember my...",
      "status": "new",
      "assignee_id": null,
      "has_screenshots": true
    }
  ],
  "nextCursor": "cursor-string",
  "total": 14
}
```

### `GET /v1/staff/feedback/:id`

**Role:** staff

**Response:**
```json
{
  "id": "uuid",
  "received_on": "2026-12-06",
  "message": "Full message text...",
  "app_info": { "app": "desktop", "version": "1.4.0", "os": "macOS", "osVersion": "15.1" },
  "status": "new",
  "assignee_id": null,
  "internal_notes": null,
  "contact_email": null,
  "screenshots": [
    { "position": 0, "type": "image/png" }
  ],
  "replies": [
    {
      "id": "uuid",
      "sent_to": "user@example.com",
      "sent_by": "staff@nekkolabs.com",
      "subject": "Re: your feedback",
      "sent_at": "2026-12-07T10:00:00Z"
    }
  ]
}
```

### `GET /v1/staff/feedback/:id/screenshots/:position/url`

**Role:** staff

Returns a short-lived signed URL for a screenshot image. The URL is served by the API
itself (`GET /v1/staff/feedback/:id/screenshots/:position/data?sig=<hmac>&exp=<unix>`).

**Response (200):**
```json
{ "url": "https://nekko-agent-api.fly.dev/v1/staff/feedback/uuid/screenshots/0/data?sig=...&exp=1733558400", "expiresAt": "2026-12-07T10:05:00Z" }
```

**Signature:** `HMAC-SHA256(key=SCREENSHOT_SIGNING_KEY, data="<feedback_id>:<position>:<exp_unix>")`,
hex-encoded.

**Error codes:**
- 404: screenshot not found at that position

### `GET /v1/staff/feedback/:id/screenshots/:position/data`

**Auth:** query params `sig` and `exp` (the signed URL); no bearer token required.

Verifies the HMAC and that `exp > now()`. Returns the image with:
- `Content-Type: image/png` or `image/jpeg`
- `Cache-Control: private, max-age=300` (matches the 5-min expiry)
- `Content-Disposition: inline`

**Error codes:**
- 403: signature invalid or expired

### `PATCH /v1/staff/feedback/:id`

**Role:** staff. Writes audit entry `set_feedback_status`.

**Request body** (all fields optional):
```json
{
  "status": "triaged",
  "assignee_id": "uuid",
  "internal_notes": "Looks like a macOS 15 regression.",
  "contact_email": "user@example.com"
}
```
`contact_email` is staff-entered; it is never read from the original submission.

**Response (200):** the updated object from `GET /v1/staff/feedback/:id`.

### `POST /v1/staff/feedback/:id/reply`

**Role:** staff. Writes audit entry `reply_feedback`.

**Request body:**
```json
{
  "to": "user@example.com",
  "subject": "Re: your feedback",
  "body": "Thanks for the report. We've filed a bug for..."
}
```

Sends from `Nekko Agent <hello@mail.nekkoagent.com>` via Resend, with answers going
to `hello@nekkoagent.com`. Once the email is accepted, sets
`feedback_triage.status = 'replied'` and inserts a `feedback_replies` row. When it
isn't, nothing is recorded, so the reply can be sent again.

**Response (202):** `{ "sent": true }`

**Error codes:**
- 400: `{"error":"invalid-email"}` for a malformed `to` address
- 400: `{"error":"empty-body"}`
- 429: rate limit (10 replies per staff member per minute)
- 502: `{"error":"email-failed"}` when Resend refuses or does not answer
- 503: `{"error":"email-not-configured"}` when no `RESEND_API_KEY` is set

## Outreach

### `GET /v1/staff/outreach/contacts`

**Role:** staff

**Query params:**
| Param | Type | Description |
|---|---|---|
| `cursor` | string? | Opaque cursor |
| `limit` | number? | 1-100, default 50 |
| `type` | string? | `creator\|press\|partner\|customer` |
| `status` | string? | `active\|paused\|done` |
| `q` | string? | Name or email prefix |

**Response:**
```json
{
  "rows": [
    {
      "id": "uuid",
      "name": "Sam Reporter",
      "email": "sam@techpress.example.com",
      "type": "press",
      "status": "active",
      "last_contact_at": "2026-11-15T00:00:00Z",
      "next_step": "Send product demo by Dec 15",
      "created_at": "2026-11-01T00:00:00Z"
    }
  ],
  "nextCursor": "cursor-string",
  "total": 42
}
```

### `POST /v1/staff/outreach/contacts`

**Role:** staff

**Request body:**
```json
{
  "name": "Sam Reporter",
  "email": "sam@techpress.example.com",
  "type": "press",
  "status": "active",
  "notes": "Covers productivity apps for TechPress.",
  "last_contact_at": "2026-11-15T00:00:00Z",
  "next_step": "Send product demo by Dec 15"
}
```

**Response (201):** the created contact.

**Error codes:**
- 409: `{"error":"duplicate"}` for same email + type

### `PATCH /v1/staff/outreach/contacts/:id`

**Role:** staff. All fields optional.

**Response (200):** the updated contact.

### `DELETE /v1/staff/outreach/contacts/:id`

**Role:** staff.

**Response (204)**

### `POST /v1/staff/outreach/contacts/import`

**Role:** staff

**Request:** `multipart/form-data` with `file` field (CSV). Max file size 1 MB.

**Response (200):**
```json
{ "imported": 38, "skipped": 2, "errors": [{"row": 5, "reason": "invalid email"}] }
```

## Newsletters

### `GET /v1/staff/newsletters`

**Role:** staff

**Query params:** `cursor`, `limit` (default 50), `status`

**Response:**
```json
{
  "rows": [
    {
      "id": "uuid",
      "subject": "Nekko Agent December update",
      "status": "sent",
      "total_count": 1247,
      "sent_count": 1241,
      "failed_count": 2,
      "created_by": "philip@nekkolabs.com",
      "created_at": "2026-12-01T10:00:00Z",
      "finished_at": "2026-12-01T10:08:00Z"
    }
  ],
  "nextCursor": null
}
```

### `POST /v1/staff/newsletters`

**Role:** staff (create/edit); admin to send.

**Request body:**
```json
{ "subject": "December update", "body_md": "# Hello\n\nThis month..." }
```

**Response (201):** `{ "id": "uuid", "status": "draft", ... }`

### `GET /v1/staff/newsletters/:id`

**Role:** staff

**Response:**
```json
{
  "id": "uuid",
  "subject": "December update",
  "body_md": "# Hello\n\nThis month...",
  "status": "draft",
  "scheduled_at": null,
  "total_count": null,
  "sent_count": 0,
  "failed_count": 0,
  "created_by": "philip@nekkolabs.com",
  "created_at": "2026-12-01T10:00:00Z",
  "started_at": null,
  "finished_at": null
}
```

### `PATCH /v1/staff/newsletters/:id`

**Role:** staff. Only allowed when `status = 'draft'`.

**Request body:** any subset of `{subject, body_md}`.

**Response (200):** updated newsletter.

**Error codes:**
- 409: `{"error":"not-draft"}` when status is not `draft`

### `GET /v1/staff/newsletters/audience-count`

**Role:** staff. Not audit-logged (read-only aggregate, no personal data returned).

**Response:**
```json
{ "count": 1247 }
```

Counts signups with `marketing_opt_in = true` AND status IN (`confirmed`, `invited`,
`joined`) AND not suppressed, UNION users with `marketing_consent = true` AND
`closed_at IS NULL` AND not suppressed, deduplicated by lower(email).

### `GET /v1/staff/newsletters/:id/preview`

**Role:** staff. Not audit-logged.

**Response:** `Content-Type: text/html`. Renders the newsletter body as HTML using the
same layout as the confirmation email (Nekko branding). Unsubscribe link uses a
placeholder URL.

### `POST /v1/staff/newsletters/:id/test-send`

**Role:** staff. Writes audit entry `newsletter_test_send`.

Sends one email to the calling staff member's account email. Does not create queue items.

**Response (202):** `{ "sent": true, "to": "staff@nekkolabs.com" }`

**Error codes:**
- 409: `{"error":"not-draft"}` for non-draft newsletters
- 502: `{"error":"email-failed"}` when the email could not be sent
- 503: `{"error":"email-not-configured"}` without `RESEND_API_KEY`

### `POST /v1/staff/newsletters/:id/send`

**Role:** admin only. Writes audit entry `newsletter_send`.

**Request body:**
```json
{ "scheduledAt": "2026-12-08T10:00:00Z" }
```
`scheduledAt` is optional. When omitted, sends immediately (or as soon as the worker
runs, within ~60 seconds).

**Side effects:**
1. Sets `newsletter_sends.status = 'scheduled'` (or `'sending'` if no `scheduledAt`).
2. Snapshots the audience into `newsletter_send_items` (one row per email, with
   idempotency key).
3. Writes `total_count`.

**Response (202):** `{ "id": "uuid", "status": "scheduled", "total_count": 1247 }`

**Error codes:**
- 400: `{"error":"invalid-scheduledAt"}` when the time can't be read
- 403: `{"error":"admin-required"}` for non-admin staff
- 409: `{"error":"not-draft"}` when already sent or sending
- 409: `{"error":"send-in-progress"}` when this staff account has another send running

### `DELETE /v1/staff/newsletters/:id/send`

**Role:** admin. Cancels a scheduled (not yet started) send.

**Response (204)**

**Error codes:**
- 409: `{"error":"already-sending"}` when `status = 'sending'`

## Push subscriptions

### `GET /v1/staff/push/vapid-public-key`

**Role:** staff. Not audit-logged.

**Response:**
```json
{ "publicKey": "BNxFV5..." }
```
Returns the base64url-encoded VAPID public key. Returns 503 when `VAPID_PUBLIC_KEY`
is not configured.

### `POST /v1/staff/push/subscriptions`

**Role:** staff. Writes audit entry `push_subscribe`.

**Request body:** standard Web Push PushSubscription JSON:
```json
{
  "endpoint": "https://fcm.googleapis.com/fcm/send/...",
  "keys": {
    "p256dh": "BNRe...",
    "auth": "tBHI..."
  }
}
```

**Response (201):** `{ "id": "uuid" }`

**Error codes:**
- 400: `{"error":"invalid-subscription"}` for missing endpoint or keys
- 409: upserts on conflict (same endpoint, update `p256dh` and `auth`)

### `DELETE /v1/staff/push/subscriptions`

**Role:** staff. Writes audit entry `push_unsubscribe`.

**Request body:** `{ "endpoint": "https://..." }`

**Response (204)**

## Notifications preferences

### `GET /v1/staff/notifications/prefs`

**Role:** staff. Returns the caller's preferences (or defaults if no row exists).

**Response:**
```json
{
  "events": {
    "waitlist_signup": true,
    "account_created": true,
    "feedback_received": true,
    "privacy_case_filed": true,
    "newsletter_finished": true
  },
  "emailDigest": true
}
```

### `PUT /v1/staff/notifications/prefs`

**Role:** staff. Writes audit entry `setting_change`.

**Request body:** same shape as the GET response.

**Response (200):** the updated preferences.

### `GET /v1/staff/notifications/defaults`

**Role:** admin only.

**Response:** same shape as prefs.

### `PUT /v1/staff/notifications/defaults`

**Role:** admin only. Writes audit entry `setting_change`.

**Request body:** same shape as prefs.

**Response (200):** the updated defaults.

## Staff members

### `GET /v1/staff/members`

**Role:** admin only.

**Response:**
```json
{
  "members": [
    { "id": "uuid", "email": "philip@nekkolabs.com", "role": "admin", "created_at": "..." },
    { "id": "uuid", "email": "travis@nekkolabs.com", "role": "staff", "created_at": "..." }
  ]
}
```

### `PATCH /v1/staff/members/:id`

**Role:** admin only. Cannot demote your own account from `admin`.

**Request body:** `{ "role": "staff" | "admin" }`

**Response (200):** `{ "id": "uuid", "role": "staff" }`

**Error codes:**
- 409: `{"error":"cannot-demote-self"}`

## Audit log

### `GET /v1/staff/audit`

**Role:** staff. Writes audit entry `view_audit_log`.

**Query params:**
| Param | Type | Description |
|---|---|---|
| `cursor` | string? | Opaque cursor (bigint `id`) |
| `limit` | number? | 1-100, default 50 |
| `actor` | string? | Staff user ID |
| `action` | string? | Filter by action name |
| `targetKind` | string? | Filter by `target_kind` |
| `since` | string? | ISO timestamp lower bound |

**Response:**
```json
{
  "rows": [
    {
      "id": 1234,
      "actor_email": "philip@nekkolabs.com",
      "action": "view_user",
      "target_kind": "user",
      "target_id": "uuid",
      "detail": {},
      "created_at": "2026-12-07T10:00:00Z"
    }
  ],
  "nextCursor": "1233"
}
```

## Database tables (migration 0030)

### `staff_members`
```sql
create table staff_members (
  user_id    uuid primary key references users (id) on delete cascade,
  role       text not null default 'staff' check (role in ('staff', 'admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
```

Seed Philip's account as admin in migration 0030.

### `invite_allow_list`
```sql
create table invite_allow_list (
  id         uuid primary key default gen_random_uuid(),
  email      text not null,
  invited_by uuid references users (id) on delete set null,
  created_at timestamptz not null default now(),
  used_at    timestamptz
);
create unique index invite_allow_list_email_key on invite_allow_list (lower(email));
```

The auth system (session creation) checks: email in `NEKKO_ACCOUNTS_ALLOWED_EMAILS`
(env var, comma-separated) OR `lower(email)` in `invite_allow_list` WHERE
`used_at IS NULL`. When a new account is created, `used_at` is set to `now()`.
This is a DB-backed extension of the existing env-var allow list; existing env-var
entries continue to work unchanged.

### `staff_push_subscriptions`
```sql
create table staff_push_subscriptions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users (id) on delete cascade,
  endpoint   text not null,
  p256dh     text not null,
  auth_key   text not null,
  created_at timestamptz not null default now()
);
create unique index staff_push_subscriptions_endpoint_key on staff_push_subscriptions (endpoint);
```

### `staff_notification_prefs`
```sql
create table staff_notification_prefs (
  user_id      uuid primary key references users (id) on delete cascade,
  events       jsonb not null default '{"waitlist_signup":true,"account_created":true,"feedback_received":true,"privacy_case_filed":true,"newsletter_finished":true}'::jsonb,
  email_digest boolean not null default true,
  updated_at   timestamptz not null default now()
);

create table staff_notification_defaults (
  id           int primary key default 1 check (id = 1),
  events       jsonb not null default '{"waitlist_signup":true,"account_created":true,"feedback_received":true,"privacy_case_filed":true,"newsletter_finished":true}'::jsonb,
  email_digest boolean not null default true,
  updated_at   timestamptz not null default now()
);
insert into staff_notification_defaults default values;
```

### `outreach_contacts`
```sql
create table outreach_contacts (
  id              uuid primary key default gen_random_uuid(),
  name            text not null check (length(name) between 1 and 200),
  email           text not null check (length(email) between 3 and 320),
  type            text not null check (type in ('creator', 'press', 'partner', 'customer')),
  status          text not null default 'active' check (status in ('active', 'paused', 'done')),
  notes           text check (length(notes) <= 10000),
  last_contact_at timestamptz,
  next_step       text check (length(next_step) <= 500),
  created_by      uuid references users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index outreach_contacts_email_type_key on outreach_contacts (lower(email), type);
```

### `newsletter_sends`
```sql
create table newsletter_sends (
  id          uuid primary key default gen_random_uuid(),
  subject     text not null check (length(subject) between 1 and 500),
  body_md     text not null check (length(body_md) <= 100000),
  status      text not null default 'draft'
              check (status in ('draft', 'scheduled', 'sending', 'sent', 'failed')),
  scheduled_at timestamptz,
  started_at  timestamptz,
  finished_at timestamptz,
  total_count int,
  sent_count  int not null default 0,
  failed_count int not null default 0,
  created_by  uuid references users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
```

### `newsletter_send_items`
```sql
create table newsletter_send_items (
  id              uuid primary key default gen_random_uuid(),
  send_id         uuid not null references newsletter_sends (id) on delete cascade,
  email           text not null,
  status          text not null default 'pending'
                  check (status in ('pending', 'sent', 'failed', 'skipped')),
  idempotency_key text not null,
  sent_at         timestamptz,
  failed_at       timestamptz,
  error           text
);
create unique index newsletter_send_items_idempotency_key on newsletter_send_items (idempotency_key);
create index newsletter_send_items_send_pending on newsletter_send_items (send_id, status)
  where status = 'pending';
```

Idempotency key: `encode(sha256(send_id::text || ':' || lower(email)), 'hex')`.

### `newsletter_unsubscribe_tokens`
```sql
create table newsletter_unsubscribe_tokens (
  email_hash  text not null,
  token       text primary key,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index newsletter_unsubscribe_tokens_email_hash on newsletter_unsubscribe_tokens (email_hash);
```

For every newsletter recipient. Token is `randomBytes(32).base64url`. Pressing the unsubscribe
button sets `users.marketing_consent = false` (with a `consent_history` row),
`signups.marketing_opt_in = false` for the address, and `used_at = now()`. A beta or waitlist
place is kept. Turning marketing off in the account does the same.

### `feedback_triage`
```sql
create table feedback_triage (
  feedback_id    uuid primary key references feedback (id) on delete cascade,
  status         text not null default 'new'
                 check (status in ('new', 'triaged', 'replied', 'closed')),
  assignee_id    uuid references users (id) on delete set null,
  internal_notes text check (length(internal_notes) <= 10000),
  contact_email  text check (contact_email is null or length(contact_email) <= 320),
  updated_at     timestamptz not null default now()
);
```

### `feedback_replies`
```sql
create table feedback_replies (
  id          uuid primary key default gen_random_uuid(),
  feedback_id uuid not null references feedback (id) on delete cascade,
  sent_to     text not null,
  sent_by     uuid references users (id) on delete set null,
  subject     text,
  body        text,
  sent_at     timestamptz not null default now()
);
```

### `staff_audit_log`
```sql
create table staff_audit_log (
  id          bigserial primary key,
  actor_id    uuid not null references users (id) on delete cascade,
  action      text not null check (action ~ '^[a-z_]+$'),
  target_kind text,
  target_id   text,
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index staff_audit_log_actor_at on staff_audit_log (actor_id, created_at desc);
create index staff_audit_log_target on staff_audit_log (target_kind, target_id)
  where target_kind is not null;
```

Audit log retention: a daily cron job deletes rows where
`created_at < now() - interval '1 year'`.

### Users table additions (in migration 0030)
```sql
alter table users
  add column if not exists marketing_consent boolean not null default false,
  add column if not exists marketing_consent_at timestamptz,
  add column if not exists last_country text check (last_country ~ '^[A-Z]{2}$'),
  add column if not exists last_seen_at timestamptz;
```

## Push notification event payloads

The server sends a Web Push message to each subscribed staff member whose preference for
the event is `true`. The push message body is a JSON string:

```json
{
  "title": "Waitlist",
  "body": "3 new waitlist signups",
  "url": "/admin/signups",
  "tag": "waitlist_signup"
}
```

| Event | `title` | `body` | `tag` |
|---|---|---|---|
| `waitlist_signup` | "Waitlist" | "N new waitlist signup(s)" | `"waitlist_signup"` |
| `account_created` | "New account" | "N new beta account(s)" | `"account_created"` |
| `feedback_received` | "Feedback" | "N new feedback message(s)" | `"feedback_received"` |
| `privacy_case_filed` | "Privacy case" | "A new privacy request was filed" | `"privacy_case"` |
| `newsletter_finished` | "Newsletter" | "Newsletter sent (N delivered)" | `"newsletter_<id>"` |

No personal data (no emails, names or IDs) in any push payload field.

Batching: for `waitlist_signup`, `account_created` and `feedback_received`, events that
arrive within 60 seconds of each other are coalesced into one notification with the
aggregate count. The batch is flushed at 60 seconds. `privacy_case_filed` and
`newsletter_finished` are always sent immediately (they are rare).

## Newsletter sending design

1. `POST /v1/staff/newsletters/:id/send` creates `newsletter_send_items` rows and sets
   `status = 'sending'`. This is synchronous (all items inserted in one transaction).
2. A worker polls `newsletter_send_items WHERE status = 'pending' ORDER BY id LIMIT 50`
   every 15 seconds, one batch at a time, after moving `scheduled` newsletters whose time
   has come to `sending`. For each batch:
   - Check consent again and mark anyone who has opted out since the snapshot `skipped`.
   - Build the HTML email (Markdown to HTML, inject unsubscribe link).
   - Call Resend once per email (one-click unsubscribe links differ), one after the other.
   - On success: `UPDATE newsletter_send_items SET status='sent', sent_at=now()`.
   - When Resend refuses that one email: `UPDATE newsletter_send_items SET status='failed', error=..., failed_at=now()`.
   - After each batch, update `newsletter_sends.sent_count` and `failed_count`.
3. When no `pending` items remain, set `newsletter_sends.status = 'sent'` and
   `finished_at = now()`. Fire the `newsletter_finished` push event.
   - When the trouble is Resend, the rate limit or our account (network, 401, 403, 429, 5xx):
     stop the batch, leave the rest `pending` for the next tick, and raise the alert.
4. Retry policy: a `failed` item is not automatically retried. The admin may trigger a
   re-queue via `POST /v1/staff/newsletters/:id/retry-failed` (planned; not in this spec).
5. Idempotency: the `idempotency_key` unique constraint prevents double-delivery if the
   worker crashes after sending but before marking the row `sent`. On restart the worker
   repeats the request with the same `Idempotency-Key` HTTP header, and Resend (which keeps
   keys for 24 hours) does not send the email again.

## Invite/allow list interaction

Current state: `NEKKO_ACCOUNTS_ALLOWED_EMAILS` is a comma-separated env var read at
startup. It is checked in `src/auth.ts` (session creation route) to gate who may create
an account.

New state: the auth check becomes:
```
isAllowed(email) = env_list.includes(lower(email))
                OR invite_allow_list row exists for lower(email) with used_at IS NULL
```

When a session is created for a newly registered account, the matching
`invite_allow_list` row is marked `used_at = now()`. This is atomic with account
creation.

The env var list continues to work without a DB round-trip for the fixed staff list.
The DB list is queried once per session-creation attempt (not cached, since the list
changes via the invite action).
