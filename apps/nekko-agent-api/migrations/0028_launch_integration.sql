-- Nekko Cloud launch integration (Floop #4591).
-- Adds the renewal_reminder_sent_at column to sim_subscriptions so the
-- 30-day annual renewal reminder job fires exactly once per period.

alter table sim_subscriptions
  add column if not exists renewal_reminder_sent_at timestamptz;
