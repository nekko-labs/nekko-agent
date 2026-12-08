-- Simulated billing provider, card-free trial and in-app invoice management.
-- Reserved migration slot: A=0025, B=0026, C=0027. Keep this in slot 0025.

-- One trial per verified email: store a hash so deleting and re-signing up does not grant another.
create table if not exists trial_email_hashes (
  email_hash  text        primary key,
  used_at     timestamptz not null default now()
);

-- Simulated subscription: one active row per user.
create table if not exists sim_subscriptions (
  id                          text        primary key,
  user_id                     uuid        not null references users(id) on delete cascade,
  plan                        text        not null default 'pro',
  status                      text        not null default 'trialing'
                              check (status in ('trialing','active','past_due','canceled')),
  interval                    text        not null default 'month'
                              check (interval in ('month','year')),
  trial_ends_at               timestamptz,
  trial_ending_notified_at    timestamptz,
  current_period_start        timestamptz not null default now(),
  current_period_end          timestamptz not null,
  cancel_at_period_end        boolean     not null default false,
  canceled_at                 timestamptz,
  early_card_bonus_granted    boolean     not null default false,
  offer_code                  text,
  retry_count                 int         not null default 0,
  next_retry_at               timestamptz,
  -- Consumer protection: age confirmation (18+) stored with a timestamp.
  age_confirmed_at            timestamptz,
  -- EU/EEA/GB statutory withdrawal waiver (Art. 16(a) CRD / CESL).
  -- Collected only for non-business buyers in those territories.
  withdrawal_waiver_at        timestamptz,
  withdrawal_waiver_terms     text,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now()
);
-- Only one active subscription per user.
create unique index if not exists sim_subscriptions_active_user
  on sim_subscriptions(user_id)
  where canceled_at is null;

-- Simulated payment method: at most one per user (test methods only, never real cards).
create table if not exists sim_payment_methods (
  id          text        primary key,
  user_id     uuid        not null references users(id) on delete cascade,
  brand       text        not null,
  last4       text        not null,
  exp_month   int         not null,
  exp_year    int         not null,
  test_method text        not null,
  created_at  timestamptz not null default now()
);
create unique index if not exists sim_payment_methods_user
  on sim_payment_methods(user_id);

-- Sequential invoice counter per seller-year (no gaps from failed attempts: number assigned at finalize).
create table if not exists invoice_counters (
  seller_year  text primary key,
  next_number  int  not null default 1
);

-- Billing details per user: for invoices.
create table if not exists sim_billing_details (
  user_id         uuid        primary key references users(id) on delete cascade,
  invoice_name    text,
  invoice_email   text,
  is_company      boolean     not null default false,
  company_name    text,
  tax_id_type     text,
  tax_id_value    text,
  address_line1   text,
  address_line2   text,
  address_city    text,
  address_region  text,
  address_postal  text,
  address_country text,
  updated_at      timestamptz not null default now()
);

-- Invoices: survive account deletion (user_id ON DELETE SET NULL).
create table if not exists sim_invoices (
  id                      text        primary key,
  user_id                 uuid        references users(id) on delete set null,
  subscription_id         text        references sim_subscriptions(id) on delete set null,
  number                  text        unique,       -- assigned at finalize
  status                  text        not null default 'draft'
                          check (status in ('draft','open','paid','void','uncollectible')),
  currency                text        not null default 'usd',
  subtotal_minor          int         not null default 0,
  tax_minor               int         not null default 0,
  total_minor             int         not null default 0,
  tax_rate                numeric(8,6),
  tax_jurisdiction        text,
  tax_wording             text,
  period_start            timestamptz,
  period_end              timestamptz,
  due_date                timestamptz,
  paid_at                 timestamptz,
  voided_at               timestamptz,
  payment_method_brand    text,
  payment_method_last4    text,
  -- Buyer snapshot (kept for tax-law retention even after account deletion).
  buyer_name              text,
  buyer_email             text,
  buyer_company           text,
  buyer_tax_id            text,
  buyer_address           jsonb,
  -- Seller snapshot (from NEKKO_SELLER_* env vars at finalize time).
  seller_name             text,
  seller_address          jsonb,
  seller_tax_registrations jsonb,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);
create index if not exists sim_invoices_user_idx
  on sim_invoices(user_id);
create index if not exists sim_invoices_sub_idx
  on sim_invoices(subscription_id);

-- Invoice line items (cascade-deleted with the invoice; invoices are never hard-deleted).
create table if not exists sim_invoice_lines (
  id           text        primary key,
  invoice_id   text        not null references sim_invoices(id) on delete cascade,
  kind         text        not null check (kind in ('plan','proration','bonus','referral_credit','tax')),
  description  text        not null,
  amount_minor int         not null,
  period_start timestamptz,
  period_end   timestamptz,
  sort_order   int         not null default 0,
  created_at   timestamptz not null default now()
);
create index if not exists sim_invoice_lines_invoice_idx
  on sim_invoice_lines(invoice_id);

-- Short-lived signed tokens for no-auth invoice downloads (10 minutes).
create table if not exists invoice_download_tokens (
  token       text        primary key,
  invoice_id  text        not null references sim_invoices(id) on delete cascade,
  expires_at  timestamptz not null default (now() + interval '10 minutes'),
  created_at  timestamptz not null default now()
);
