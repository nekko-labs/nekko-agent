-- A browser that proved an email address on a shared file's page
-- (nekkoagent.com/s/<id>), so opening a link again doesn't need a new code.
-- The token opens shared files that address may open, as a viewer, and adds
-- reviews there. It is never an account token: it can't sync, bill, share or
-- change anything, and who may open each file is still checked on every use.
-- Exactly one of user_id (has an account) and guest_id (doesn't) is set.
create table share_visitors (
  token_hash  bytea primary key,
  user_id     uuid references users (id) on delete cascade,
  guest_id    uuid references library_guests (id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  check ((user_id is null) <> (guest_id is null))
);
create index share_visitors_user on share_visitors (user_id);
create index share_visitors_guest on share_visitors (guest_id);
create index share_visitors_expiry on share_visitors (expires_at);
