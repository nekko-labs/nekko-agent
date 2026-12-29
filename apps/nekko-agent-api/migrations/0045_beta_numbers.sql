-- A beta member's number, shown on the card they get when they confirm.
-- Given once, in the order people confirmed, and never reused: a number whose
-- signup was deleted stays a gap.
alter table signups add column beta_number int;

create sequence beta_number_seq as int;

update signups s set beta_number = n.n
from (
  select id, row_number() over (order by coalesce(confirmed_at, created_at), id) as n
  from signups
  where list = 'beta' and status in ('confirmed', 'invited', 'joined')
) n
where s.id = n.id;

select setval('beta_number_seq', (select coalesce(max(beta_number), 0) + 1 from signups), false);

create unique index signups_beta_number_key on signups (beta_number) where beta_number is not null;
