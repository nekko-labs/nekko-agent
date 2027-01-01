-- Idempotency log for lifecycle (transactional) emails.
-- One row per (kind, key): a second send attempt for the same event is a no-op.
-- user_id goes null on account deletion; the kind+key dedup still holds.
-- No email address or message body is ever stored here.
create table if not exists lifecycle_email_log (
  id         bigserial    primary key,
  user_id    uuid         references users(id) on delete set null,
  kind       text         not null,
  key        text         not null,
  sent_at    timestamptz  not null default now(),
  unique (kind, key)
);
create index on lifecycle_email_log (user_id);
