-- Nekko App routing (decision 0168): linked GitHub identity, webhook delivery
-- dedupe, pending request queue, and the daily-reply log.

-- Linked GitHub identity on the account.
alter table users
  add column if not exists github_user_id bigint,
  add column if not exists github_login   text;
-- One account per GitHub user; NULL rows are excluded from the unique index.
create unique index if not exists users_github_user_id on users (github_user_id)
  where github_user_id is not null;
create index if not exists users_github_login on users (lower(github_login))
  where github_login is not null;

-- Webhook delivery dedupe: each X-GitHub-Delivery UUID is recorded on arrival.
-- Rows older than 7 days are swept by a background job; we only need to
-- prevent replaying the same delivery in the brief window GitHub retries in.
create table if not exists github_webhook_deliveries (
  delivery_id  text        primary key,
  received_at  timestamptz not null default now()
);
create index if not exists github_webhook_deliveries_at
  on github_webhook_deliveries (received_at);

-- Pending request queue: one row per (repo, comment_id).
-- States: waiting -> offered -> leased -> done | failed | expired.
create table if not exists pending_github_requests (
  id                 bigserial   primary key,
  repo               text        not null,
  comment_id         text        not null,
  github_user_id     bigint      not null,
  requester_user_id  uuid        references users (id) on delete set null,
  installation_id    bigint      not null,
  payload            jsonb       not null,
  state              text        not null default 'waiting'
                       check (state in ('waiting','offered','leased','done','failed','expired')),
  offered_to         text,       -- device_id currently holding the offer
  offer_expires_at   timestamptz,
  lease_until        timestamptz,
  attempts           int         not null default 0,
  hinted_at          timestamptz, -- when the once-a-day reply went out for it
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (repo, comment_id)
);
create index if not exists pending_github_requests_user_state
  on pending_github_requests (requester_user_id, state, created_at)
  where requester_user_id is not null;
create index if not exists pending_github_requests_state
  on pending_github_requests (state, created_at);

-- Daily-reply log: at most one bot reply per GitHub user per 24 hours.
create table if not exists github_daily_reply_log (
  id             bigserial   primary key,
  github_user_id bigint      not null,
  replied_at     timestamptz not null default now()
);
create index if not exists github_daily_reply_log_user
  on github_daily_reply_log (github_user_id, replied_at);
