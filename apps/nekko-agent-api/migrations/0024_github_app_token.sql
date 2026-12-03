-- Audit log for GitHub App token mints (phase 3: token broker).
-- No token is stored, only who minted one and for which repo.
create table if not exists github_app_token_mints (
  id         bigserial    primary key,
  user_id    uuid         not null references users(id) on delete cascade,
  repo       text         not null,
  minted_at  timestamptz  not null default now()
);
create index on github_app_token_mints (user_id);
