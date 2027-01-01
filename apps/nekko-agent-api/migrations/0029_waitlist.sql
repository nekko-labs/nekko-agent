-- Nekko Cloud waitlist: early-access tagging and the 'cloud' list (Floop #4628).
-- early_access marks joiners before the open sign-up date, so the team can
-- offer them an early-access offer at launch. Set to true while the account
-- gate (NEKKO_ACCOUNTS_ALLOWED_DOMAINS / _EMAILS) is active, false once it is
-- removed. The 'cloud' list key is registered in signups.ts alongside 'beta'
-- and 'app'; its source values come from the CLOUD_SOURCES allowlist there.

alter table signups
  add column if not exists early_access boolean not null default false;

create index if not exists signups_early_access_idx on signups (list, early_access, created_at)
  where early_access = true;
