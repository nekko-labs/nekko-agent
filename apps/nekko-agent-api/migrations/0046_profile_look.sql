-- A profile's name, colour and icon (a built-in cat's id, or a small picture),
-- so one profile looks the same on every device signed in to the account, on
-- every plan. Only what PROFILE_LOOK in account-management.ts allows. The number
-- grows with each change, so a device reads the look only when it is new.
-- Deleted with the user.
alter table users add column if not exists profile_look jsonb;
alter table users add column if not exists profile_look_rev integer not null default 0;
