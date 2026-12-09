-- Sealed files for Library items over the inline limit (issue #4434).
-- Keys are <user_id>/<blob_id>; bytes pass directly to object storage,
-- never through this service. The service stores only sizes, states and
-- references: nothing about contents, names, types or keys.

-- One sealed file per upload session.
create table sync_blobs (
  id           text primary key check (id ~ '^[A-Za-z0-9_-]{43}$'),
  user_id      uuid not null references users (id) on delete cascade,
  collection   text not null,
  object_id    text not null,
  bytes        bigint not null check (bytes >= 1 and bytes <= 2147491840),
  part_bytes   bigint not null,
  parts        int not null,
  upload_id    text,
  state        text not null default 'uploading' check (state in ('uploading', 'ready')),
  created_at   timestamptz not null default now(),
  touched_at   timestamptz not null default now(),
  completed_at timestamptz
);
create index sync_blobs_user on sync_blobs (user_id, state);
create index sync_blobs_touched on sync_blobs (touched_at) where state = 'uploading';
create index sync_blobs_completed on sync_blobs (completed_at) where state = 'ready';

-- Which revisions name which blobs (current and kept history revisions).
create table sync_blob_refs (
  user_id    uuid not null references users (id) on delete cascade,
  collection text not null,
  object_id  text not null,
  revision   bigint not null check (revision >= 1),
  blob_id    text not null references sync_blobs (id) on delete cascade,
  primary key (user_id, collection, object_id, revision, blob_id)
);
create index sync_blob_refs_blob on sync_blob_refs (blob_id);

-- Retry queue for store deletes that fail transiently.
create table sync_blob_deletes (
  key        text primary key,
  queued_at  timestamptz not null default now(),
  attempts   int not null default 0,
  next_at    timestamptz not null default now()
);

-- Extend sync_usage for blob bytes and reservations.
alter table sync_usage
  add column if not exists blob_bytes     bigint not null default 0,
  add column if not exists reserved_bytes bigint not null default 0;
