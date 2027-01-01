-- Self-serve account management (Floop #4585): profile, consent history,
-- and account closure with a 14-day grace period.

-- users.display_name: the person's preferred display name (separate from the
--   signup name, which belongs to the waitlist row, not the account).
-- users.marketing_consent: current marketing-email preference (true = opted in).
-- users.product_updates_consent: product-update emails (separate from transactional).
-- users.delete_at: set when a closure is requested; the account hard-deletes after this.
alter table users
  add column if not exists display_name text check (char_length(display_name) between 1 and 200),
  add column if not exists marketing_consent boolean not null default false,
  add column if not exists product_updates_consent boolean not null default false,
  add column if not exists delete_at timestamptz;

-- Consent history: one row per change per category (GDPR Art. 7(3)).
-- Withdrawing consent is recorded the same way as giving it.
create table if not exists consent_history (
  id            bigint generated always as identity primary key,
  user_id       uuid not null references users (id) on delete cascade,
  kind          text not null check (kind in ('marketing', 'product_updates')),
  value         boolean not null,
  policy_version text check (policy_version ~ '^[A-Za-z0-9._-]{1,32}$'),
  recorded_at   timestamptz not null default now()
);

create index if not exists consent_history_user on consent_history (user_id, recorded_at desc);

-- Label the api_tokens for the sessions list.
-- (label already exists from 0002; expires_at from 0002; last_used_at from 0002)
-- No schema change needed: api_tokens already has id, label, purpose, created_at,
-- last_used_at, revoked_at, device_id.
