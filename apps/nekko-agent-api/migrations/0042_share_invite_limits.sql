-- When a "shared with you" email went out, so one address gets at most one a day
-- per share and one account sends a limited number a day. The address is kept as
-- its SHA-256 only, and rows go after a day. share_id is not a foreign key:
-- deleting a share must not hand its owner the day's allowance back.
create table share_invite_emails (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references users (id) on delete cascade,
  share_id    text not null,
  email_hash  text not null,
  sent_at     timestamptz not null default now()
);
create index share_invite_emails_user on share_invite_emails (user_id, sent_at);

-- An edit link stops for good when its share is restricted or stopped.
update library_shares set edit_hash = null
 where edit_hash is not null and (access <> 'link' or deleted_at is not null);
