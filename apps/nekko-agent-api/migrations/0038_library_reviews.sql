alter table library_shares add column feedback boolean not null default false;

-- Addresses are private. The client never supplies an author's identifier.
create table library_guests (
  id uuid primary key default gen_random_uuid(),
  email text unique not null,
  name text,
  verified_at timestamptz not null default now(),
  product_updates_at timestamptz,
  consent_version text
);
create table library_review_marks (
  id serial primary key,
  share_id text not null references library_shares(id) on delete cascade,
  revision integer not null,
  author text not null,
  sealed text not null check (length(sealed) between 32 and 8192),
  created_at timestamptz not null default now()
);
create index library_review_page on library_review_marks(share_id, revision, id);
