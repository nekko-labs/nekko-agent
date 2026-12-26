-- Which API machine does the work that lives in one process (leader.ts). One row; the lease is renewed every few seconds.
create table api_leader (
  id       int primary key check (id = 1),
  machine  text not null,
  until    timestamptz not null
);
