-- Nekko Cloud internal team dashboard (Floop #4630, issue #4308).
-- Staff-only admin section: user directory, waitlist invites, feedback triage,
-- outreach contacts, newsletters, push notifications and audit log.
-- Decision: 0153.

-- Staff roles: team accounts who get the admin section; a subset are admins.
create table staff_members (
  user_id    uuid primary key references users (id) on delete cascade,
  role       text not null default 'staff' check (role in ('staff', 'admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Seed Philip as admin; the users row must already exist (created on first sign-in).
-- This insert is a no-op if Philip hasn't signed in yet; a one-off migration script
-- or manual promotion can seed it once he does. We use on conflict do nothing so
-- repeated migrations are safe.
insert into staff_members (user_id, role)
  select id, 'admin' from users where lower(email) = 'philip@nekkolabs.com'
  on conflict do nothing;

-- DB-backed invite allowlist: extends NEKKO_ACCOUNTS_ALLOWED_EMAILS env var.
-- Auth checks: env list OR (this table, used_at IS NULL).
create table invite_allow_list (
  id         uuid primary key default gen_random_uuid(),
  email      text not null,
  invited_by uuid references users (id) on delete set null,
  created_at timestamptz not null default now(),
  used_at    timestamptz
);
create unique index invite_allow_list_email_key on invite_allow_list (lower(email));

-- Web Push subscriptions for staff (one per browser/device endpoint).
create table staff_push_subscriptions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users (id) on delete cascade,
  endpoint   text not null,
  p256dh     text not null,
  auth_key   text not null,
  created_at timestamptz not null default now()
);
create unique index staff_push_subscriptions_endpoint_key on staff_push_subscriptions (endpoint);

-- Per-staff push and email-digest preferences.
create table staff_notification_prefs (
  user_id      uuid primary key references users (id) on delete cascade,
  events       jsonb not null default '{"waitlist_signup":true,"account_created":true,"feedback_received":true,"privacy_case_filed":true,"newsletter_finished":true}'::jsonb,
  email_digest boolean not null default true,
  updated_at   timestamptz not null default now()
);

-- Global defaults (single row, id always 1).
create table staff_notification_defaults (
  id           int primary key default 1 check (id = 1),
  events       jsonb not null default '{"waitlist_signup":true,"account_created":true,"feedback_received":true,"privacy_case_filed":true,"newsletter_finished":true}'::jsonb,
  email_digest boolean not null default true,
  updated_at   timestamptz not null default now()
);
insert into staff_notification_defaults default values;

-- Outreach contacts (press, creators, partners, customers).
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

-- Newsletter drafts and sends.
create table newsletter_sends (
  id           uuid primary key default gen_random_uuid(),
  subject      text not null check (length(subject) between 1 and 500),
  body_md      text not null check (length(body_md) <= 100000),
  status       text not null default 'draft'
               check (status in ('draft', 'scheduled', 'sending', 'sent', 'failed')),
  scheduled_at timestamptz,
  started_at   timestamptz,
  finished_at  timestamptz,
  total_count  int,
  sent_count   int not null default 0,
  failed_count int not null default 0,
  created_by   uuid references users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- One row per recipient per send; idempotency key prevents double-delivery.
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

-- Per-user unsubscribe tokens for newsletter recipients (users table rows).
-- Signing up rows already have their own unsubscribe_token column.
create table newsletter_unsubscribe_tokens (
  email_hash  text not null,
  token       text primary key,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index newsletter_unsubscribe_tokens_email_hash on newsletter_unsubscribe_tokens (email_hash);

-- Feedback triage layer: status, assignee, notes.
create table feedback_triage (
  feedback_id    uuid primary key references feedback (id) on delete cascade,
  status         text not null default 'new'
                 check (status in ('new', 'triaged', 'replied', 'closed')),
  assignee_id    uuid references users (id) on delete set null,
  internal_notes text check (length(internal_notes) <= 10000),
  contact_email  text check (contact_email is null or length(contact_email) <= 320),
  updated_at     timestamptz not null default now()
);

-- Outbound staff replies to feedback submitters.
create table feedback_replies (
  id          uuid primary key default gen_random_uuid(),
  feedback_id uuid not null references feedback (id) on delete cascade,
  sent_to     text not null,
  sent_by     uuid references users (id) on delete set null,
  subject     text,
  sent_at     timestamptz not null default now()
);
-- Note: reply body is intentionally not stored (privacy: never log message bodies).

-- Immutable audit trail of every staff action on personal data.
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

-- New columns on users for dashboard display.
alter table users
  add column if not exists marketing_consent boolean not null default false,
  add column if not exists marketing_consent_at timestamptz,
  add column if not exists last_country text check (last_country ~ '^[A-Z]{2}$'),
  add column if not exists last_seen_at timestamptz;
