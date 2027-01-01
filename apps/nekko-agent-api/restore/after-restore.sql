-- Run on production right after the database was put back to an earlier time, before
-- the API starts again: docs/runbooks/database-backup-and-restore.md. It takes back
-- what a restore wrongly returns: deleted accounts, signed-out devices, withdrawn
-- shares and consent. The runbook first copies these columns from the branch that
-- holds the data as it was just before the restore, into the schema before_restore:
-- copy users id,delete_at,marketing_consent,product_updates_consent
-- copy signups id,status,marketing_opt_in
-- copy email_suppressions email_hash,created_at
-- copy api_tokens id,revoked_at
-- copy sync_devices id,revoked_at
-- copy hypergate_oauth_grants id,revoked_at
-- copy passkeys id
-- copy orgs id
-- copy org_members org_id,user_id,role
-- copy library_shares id,access,link_role,edit_hash,deleted_at
-- copy library_share_people share_id,email,role
-- copy sync_change_seq last_value

begin;

-- A copy that failed looks like "everything was deleted since": stop instead.
do $$
declare t text; here boolean; copied boolean;
begin
  for t in select table_name from information_schema.tables where table_schema = 'before_restore' loop
    execute format('select exists (select 1 from public.%I)', t) into here;
    execute format('select exists (select 1 from before_restore.%I)', t) into copied;
    if here and not copied then raise exception 'before_restore.% is empty: copy it again, or check by hand', t; end if;
  end loop;
end $$;

-- Deleted since: the hourly closure sweep deletes them again, everywhere. A day from now, so a mistake here can be undone.
update users u set delete_at = now() + interval '1 day' where not exists (select 1 from before_restore.users b where b.id = u.id);
-- Closures asked for or taken back since, and consent withdrawn since.
update users u set delete_at = b.delete_at,
    marketing_consent = u.marketing_consent and b.marketing_consent,
    product_updates_consent = u.product_updates_consent and b.product_updates_consent
  from before_restore.users b where b.id = u.id;
delete from signups s where not exists (select 1 from before_restore.signups b where b.id = s.id);
update signups s set marketing_opt_in = s.marketing_opt_in and b.marketing_opt_in, status = case when b.status = 'unsubscribed' then b.status else s.status end
  from before_restore.signups b where b.id = s.id;
insert into email_suppressions (email_hash, created_at) select email_hash, created_at from before_restore.email_suppressions on conflict do nothing;

-- Sign-ins, devices, connected apps and passkeys removed since.
update api_tokens t set revoked_at = coalesce(t.revoked_at, b.revoked_at, now())
  from api_tokens x left join before_restore.api_tokens b on b.id = x.id where x.id = t.id and (b.id is null or b.revoked_at is not null);
update sync_devices d set revoked_at = coalesce(d.revoked_at, b.revoked_at, now())
  from sync_devices x left join before_restore.sync_devices b on b.id = x.id where x.id = d.id and (b.id is null or b.revoked_at is not null);
update hypergate_oauth_grants g set revoked_at = coalesce(g.revoked_at, b.revoked_at, now())
  from hypergate_oauth_grants x left join before_restore.hypergate_oauth_grants b on b.id = x.id where x.id = g.id and (b.id is null or b.revoked_at is not null);
delete from passkeys p where not exists (select 1 from before_restore.passkeys b where b.id = p.id);

-- People taken out of an organization or a shared file since, and files no longer shared.
delete from orgs o where not exists (select 1 from before_restore.orgs b where b.id = o.id);
delete from org_members m where not exists (select 1 from before_restore.org_members b where b.org_id = m.org_id and b.user_id = m.user_id);
update org_members m set role = b.role from before_restore.org_members b where b.org_id = m.org_id and b.user_id = m.user_id;
delete from library_shares s where not exists (select 1 from before_restore.library_shares b where b.id = s.id);
update library_shares s set access = b.access, link_role = b.link_role, edit_hash = b.edit_hash, deleted_at = b.deleted_at
  from before_restore.library_shares b where b.id = s.id;
delete from library_share_people p where not exists (select 1 from before_restore.library_share_people b where b.share_id = p.share_id and b.email = p.email);
update library_share_people p set role = b.role from before_restore.library_share_people b where b.share_id = p.share_id and b.email = p.email;

-- Devices ask for "changes after number N". New changes must be numbered past every N already handed out.
select setval('sync_change_seq', greatest((select last_value from sync_change_seq), (select last_value from before_restore.sync_change_seq)) + 1000);

drop schema before_restore cascade;
commit;
