-- Passkeys for the Nekko Cloud account (#4646): a way to sign in that is not the
-- emailed code. The email code always still works, so no account depends on one.
--
-- Only public material is stored: the credential id, the public key and the sign
-- count. A private key never leaves the person's device. Deleted with the user.
create table passkeys (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references users (id) on delete cascade,
  -- base64url, as the browser reports it; globally unique because a sign-in finds the account by it.
  credential_id text not null unique check (char_length(credential_id) between 16 and 1400),
  -- base64url of the COSE public key.
  public_key    text not null,
  counter       bigint not null default 0,
  transports    text[] not null default '{}',
  -- 'singleDevice' or 'multiDevice' (a synced passkey), and whether it is backed up.
  device_type   text not null default 'singleDevice' check (device_type in ('singleDevice', 'multiDevice')),
  backed_up     boolean not null default false,
  name          text not null check (char_length(name) between 1 and 60),
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz
);
create index passkeys_user on passkeys (user_id, created_at);

-- One-time challenges for a registration or a sign-in. A challenge is consumed
-- (deleted) the first time it is read, and expires on its own after minutes.
create table passkey_challenges (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null check (kind in ('register', 'sign-in')),
  challenge  text not null,
  -- A registration belongs to the signed-in account; a sign-in has no account yet.
  user_id    uuid references users (id) on delete cascade,
  expires_at timestamptz not null
);
create index passkey_challenges_expires on passkey_challenges (expires_at);

-- The offer and the reminder (design: nekko-designs/web-sign-in-design-v3.html).
-- passkey_offered_at: the passkey step was shown (or the account predates it);
-- null means a new account that has not been offered one yet.
-- passkey_dismissals / passkey_remind_after: "Later" on the account reminder hides
-- it for 30 days; after a second dismissal it does not come back.
alter table users
  add column passkey_offered_at   timestamptz,
  add column passkey_dismissals   integer not null default 0 check (passkey_dismissals between 0 and 2),
  add column passkey_remind_after timestamptz;
-- Accounts that exist already get the reminder, not the first-sign-in step.
update users set passkey_offered_at = now();
