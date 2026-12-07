-- EU and UK compliance gaps: withdrawal function, VIES verification.
-- Floop #4636, #4637, #4638. Migration slot: 0031.

-- Withdrawal tracking: when the consumer exercised the statutory right of withdrawal.
alter table sim_subscriptions
  add column if not exists withdrawal_at              timestamptz,
  add column if not exists withdrawal_refund_minor    int,
  -- Tracks the start of the most recent contract period for the 14-day window.
  -- Set at subscription creation and refreshed on a yearly upgrade.
  add column if not exists last_contract_change_at    timestamptz;

-- VIES verification result for EU VAT numbers.
-- null  = not checked (uk_vat or other non-EU types, or not yet attempted)
-- 'verified' = VIES confirmed valid
-- 'invalid'  = VIES confirmed invalid
-- 'pending'  = VIES was unreachable; standard VAT applied; retry later
alter table sim_billing_details
  add column if not exists tax_id_vies_status   text
    check (tax_id_vies_status in ('verified', 'invalid', 'pending')),
  add column if not exists tax_id_verified_at   timestamptz,
  add column if not exists tax_id_verification_ref text;
