-- Who may open a shared Library file (#4485). The key still lives only in the
-- link's #fragment; this decides who the service hands the sealed bytes to.
--
-- access: 'link' anyone with the link (what every share was before), 'org'
-- members of org_id plus the people listed, 'people' only the people listed.
-- link_role: what general access lets someone do, view or also save a version.
-- A deleted org leaves org_id null, which then admits only the people listed.
alter table library_shares
  add column access    text not null default 'link' check (access in ('people', 'org', 'link')),
  add column link_role text not null default 'viewer' check (link_role in ('viewer', 'editor')),
  add column org_id    uuid references orgs (id) on delete set null;

-- People a share is addressed to, by email (lower-case), whether or not they
-- have an account yet: they open it by signing in as that address.
create table library_share_people (
  share_id   text not null references library_shares (id) on delete cascade,
  email      text not null check (email = lower(email) and char_length(email) between 3 and 254),
  role       text not null check (role in ('viewer', 'editor')),
  added_at   timestamptz not null default now(),
  opened_at  timestamptz,
  primary key (share_id, email)
);

create index library_share_people_email on library_share_people (email);
