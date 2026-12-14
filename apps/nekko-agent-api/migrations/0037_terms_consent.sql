-- Accepting the Terms and Privacy policy when an account is made from a share
-- invite (decision 0177). The invite page asks for it on the button that makes
-- the account, and the version shown is recorded here with the time, the same
-- way marketing consent is.
alter table consent_history drop constraint if exists consent_history_kind_check;
alter table consent_history add constraint consent_history_kind_check
  check (kind in ('marketing', 'product_updates', 'terms'));
