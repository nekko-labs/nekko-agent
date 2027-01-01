# Database backup and restore

How to get Nekko Cloud's data back after a bad migration, a wrong `delete` or a lost
database. Production is Postgres on [Neon](https://neon.com), read and written only by
`apps/nekko-agent-api` (Fly app `nekko-agent-api`).

> **Not rehearsed yet.** The commands come from Neon's and Fly's documentation as of
> 2026-12-31. Only the clean-up SQL is tested (`src/after-restore.test.ts`). Do
> [the rehearsal](#rehearse-it) once, then change this note to its date and how long it took.

## What we can go back to

| | How far back | Needs |
| --- | --- | --- |
| **Instant restore**: any second in the history window | Free: 6 hours, at most 1 GB of changes. Launch: 1 day, up to 7. Scale: 1 day, up to 30 | Nothing; it is always on. On a paid plan, raise the window in the project's settings |
| **Snapshot**: one saved moment | As long as it is kept | Free: one, by hand. Paid: 100 by hand, and a schedule |
| **`pg_dump` file**: a copy outside Neon | As long as it is kept | Someone to make it. The only one that survives losing the Neon project |

Check the plan and the window in the Neon console before relying on this table.

Before a risky migration, take a snapshot. On the Free plan it replaces the only one, so delete the old one first:

```bash
neon snapshots create --branch "$BRANCH" --name before-0050
```

## First, in every case

1. **Write down the time it went wrong, in UTC**, and stop whatever is still causing it. On the Free plan you have six hours from that moment, so do step 3 before investigating.
2. Set up a shell. `neon` comes from `npm i -g neonctl`; `psql` and `pg_dump` must be at least the server's Postgres version. Keep connection strings in variables, never in a file or a chat.

   ```bash
   export NEON_PROJECT_ID=...            # Neon console > Settings
   BRANCH=...                            # the default branch: neon branches list
   T=2026-12-31T09:55:00Z                # a minute before it went wrong
   ```
3. **Make a branch of that moment.** It changes nothing in production, and it keeps the data once the window has passed.

   ```bash
   neon branches create --name "look-$(date +%m%d)" --parent "$T"
   GOOD=$(neon connection-string "look-$(date +%m%d)")
   psql "$GOOD" -c 'select count(*) from users'
   ```

   If the damage is already there, delete the branch and try an earlier `T`.
4. If personal data was lost or exposed, start [the privacy incident page](privacy-incident.md) too: losing data for good can be a breach.

Then choose:

- **Some rows or one table are wrong:** [copy them back](#copy-rows-back). Everyone else's work since then is kept. Prefer this.
- **The whole database is wrong:** [put it back in time](#put-the-whole-database-back). Everything anyone did after `T` is lost.
- **The Neon project is gone:** [load a dump](#load-a-dump-into-a-new-project).

## Copy rows back

Read the rows from the branch, put them in a table of their own in production, compare, then write:

```bash
PROD=$(neon connection-string "$BRANCH")
psql "$PROD" -c 'create schema repair' -c 'create table repair.orgs as select * from orgs with no data'
psql "$GOOD" -c 'copy orgs to stdout' | psql "$PROD" -c 'copy repair.orgs from stdin'
psql "$PROD"    # begin; insert ... select ... from repair.orgs on conflict do nothing; check; commit; drop schema repair cascade;
```

Leave out anyone who deleted their account since `T` (rows whose `user_id` is no longer in `users`).

## Put the whole database back

The connection string stays the same, so no secret changes. Every database on the branch goes back.

1. **Stop the API**, so nothing is written and no hourly job runs on half-restored data. Note the machines and regions first; `fly machine stop` is not enough, because a request starts it again.

   ```bash
   fly scale show -a nekko-agent-api
   fly scale count 0 -a nekko-agent-api
   ```
2. **Restore.** What was there is kept as the branch `before-restore`.

   ```bash
   neon branches restore "$BRANCH" "^self@$T" --preserve-under-name before-restore
   ```
3. **Take back what the restore returned.** It also brings back accounts people deleted, devices they signed out, files they stopped sharing and emails they unsubscribed. From `apps/nekko-agent-api`:

   ```bash
   PROD=$(neon connection-string "$BRANCH")
   BEFORE=$(neon connection-string before-restore)    # add a compute in the console if it has none
   (
     set -euo pipefail
     psql "$PROD" -v ON_ERROR_STOP=1 -c 'create schema before_restore'
     grep '^-- copy ' restore/after-restore.sql | while read -r _ _ table columns; do
       psql "$PROD" -v ON_ERROR_STOP=1 -c "create table before_restore.$table as select $columns from public.$table with no data" </dev/null
       psql "$BEFORE" -v ON_ERROR_STOP=1 -c "copy (select $columns from public.$table) to stdout" </dev/null |
         psql "$PROD" -v ON_ERROR_STOP=1 -c "copy before_restore.$table from stdin"
     done
     psql "$PROD" -v ON_ERROR_STOP=1 -f restore/after-restore.sql
   )
   ```

   If any line fails, run `drop schema before_restore cascade` on production and start this step again. The SQL runs whole or not at all, and refuses when a copy came out empty. If `T` is before a migration that added one of the listed tables or columns, the copy fails: take that line out of a copy of the file, with its statements.
4. **Check who will be deleted.** Accounts deleted since `T` are set to be deleted again a day from now. The number should be small and make sense:

   ```bash
   psql "$PROD" -c "select count(*) from users where delete_at is not null"
   ```
5. **Start the API** with the machines from step 1. Migrations newer than `T` run by themselves as it starts. If a migration caused this, deploy a version without it first (README, "API availability and recovery").

   ```bash
   fly scale count 1 --region iad -a nekko-agent-api    # then the others
   curl -fsS https://nekko-agent-api.fly.dev/readyz
   ```
6. **Check it works:** sign in, open a synced chat on two devices, and read `api_failures` for new errors.
7. Tell people what was lost: anything saved to Nekko Cloud between `T` and the restore.
8. Keep `before-restore` for a week in case something was missed, then delete it and the `look-` branch. They hold deleted people's data.

What this does not fix:

- **Stripe** is not restored. Compare subscriptions changed since `T` with the dashboard and resend those webhooks.
- **Deleted Library files** stay deleted: their contents are not in the database.
- **Synced data** goes back for everyone. Devices that already have newer copies send them again only when something changes, and an account that made new sync keys since `T` may have to set up sync again. Nobody has tried this.
- **Cloud machines** made or removed since `T` no longer match Fly: compare `cloud_machines` with `fly machine list -a nekko-cloud-machines`.

## Make a dump

```bash
umask 077
pg_dump -Fc -d "$(neon connection-string "$BRANCH")" -f nekko-$(date +%Y%m%d).dump
```

The file holds everyone's email address. Keep it encrypted, off laptops, for no longer than 30 days: someone who deletes their account is still in it.

## Load a dump into a new project

1. Create a project in `aws-us-east-1` with a database of the same name.
2. `pg_restore --no-owner --no-acl --exit-on-error -d "<its direct connection string>" nekko-YYYYMMDD.dump`
3. Put its **pooled** connection string in `DATABASE_URL` with `fly secrets set`, which restarts the API.
4. There is no `before-restore` branch to compare with. Find accounts deleted since the dump in the API's logs and in Stripe, and delete them again.

## Rehearse it

Once, then after any large schema change, on a copy so production is never touched:

1. `neon branches create --name rehearsal`, and use it as `BRANCH`.
2. On it, delete an account and revoke a token. Then do steps 2 to 4 of [Put the whole database back](#put-the-whole-database-back) with a `T` just before that.
3. Run the API on this computer against it (`DATABASE_URL=... npm start`), without the Stripe, email and Fly keys, and sign in.
4. Delete the branches. Write the date, how long it took and what was wrong here.
