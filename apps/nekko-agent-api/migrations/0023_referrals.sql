-- Referrals (issue #3935): every paying account gets a personal code, a new
-- account can be attributed to the code it arrived with, and the referrer is
-- credited once, on the referred account's first paid invoice.

alter table users add column referral_code text unique;
-- Who brought this account in. Never the account itself.
alter table users add column referred_by uuid references users (id) on delete set null;
alter table users add column referred_at timestamptz;
alter table users add constraint users_no_self_referral check (referred_by is null or referred_by <> id);

-- One row per referred account: the first paid invoice decides, and a retry
-- of the same webhook finds this row instead of crediting twice.
--   pending   claimed, the Stripe credit is not confirmed yet (a retry finishes it)
--   credited  the referrer's Stripe customer balance was credited
--   capped    the referrer already earned the yearly maximum
--   skipped   the referrer has no Stripe customer to credit
create table referral_credits (
  referred_user_id   uuid primary key references users (id) on delete cascade,
  referrer_id        uuid not null references users (id) on delete cascade,
  status             text not null check (status in ('pending', 'credited', 'capped', 'skipped')),
  amount_cents       integer not null default 0,
  invoice_id         text,
  stripe_balance_txn text,
  created_at         timestamptz not null default now(),
  credited_at        timestamptz
);

create index referral_credits_referrer on referral_credits (referrer_id, created_at);
