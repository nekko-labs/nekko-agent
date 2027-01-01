create table if not exists api_failures (
  occurred_at timestamptz not null,
  diagnostic jsonb not null
);
create index if not exists api_failures_time on api_failures(occurred_at);
