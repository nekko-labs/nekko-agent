/**
 * restore/after-restore.sql: a restored database must not bring back accounts, sign-ins,
 * shares or consent that were taken away since (docs/runbooks/database-backup-and-restore.md).
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { migrate } from "./migrate.js";
import { pgliteDb } from "./test-db.js";

const SQL = readFileSync(new URL("../restore/after-restore.sql", import.meta.url), "utf8");
const COPIES = [...SQL.matchAll(/^-- copy (\w+) (\S+)$/gm)].map(([, table, columns]) => ({ table, columns }));

/** `restored` is the past the database went back to; `before` is what it held when it was restored. */
let restored: PGlite;
let before: PGlite;

const KEEP = "00000000-0000-4000-8000-000000000001";
const GONE = "00000000-0000-4000-8000-000000000002";
const ORG = "00000000-0000-4000-8000-0000000000aa";
const SHARE = "a".repeat(22);

beforeEach(async () => {
  restored = new PGlite();
  await migrate(pgliteDb(restored), undefined, { lock: false });
  await restored.exec(`
    insert into users (id, email, marketing_consent) values ('${KEEP}', 'keep@example.com', true), ('${GONE}', 'gone@example.com', true);
    insert into signups (email, marketing_opt_in) values ('keep@example.com', true), ('gone@example.com', true);
    insert into api_tokens (user_id, token_hash) values ('${KEEP}', decode(repeat('01', 32), 'hex')), ('${KEEP}', decode(repeat('02', 32), 'hex'));
    insert into orgs (id, name) values ('${ORG}', 'Cats');
    insert into org_members (org_id, user_id, role) values ('${ORG}', '${KEEP}', 'owner'), ('${ORG}', '${GONE}', 'member');
    insert into library_shares (id, user_id, blob) values ('${SHARE}', '${KEEP}', '\\x00');
    insert into library_share_people (share_id, email, role) values ('${SHARE}', 'friend@example.com', 'editor');
  `);
  before = new PGlite({ loadDataDir: await restored.dumpDataDir("none") });
  // What people did after the time the database goes back to.
  await before.exec(`
    insert into email_suppressions (email_hash) values (repeat('ab', 32));
    delete from signups where email = 'gone@example.com';
    delete from users where id = '${GONE}';
    update users set marketing_consent = false;
    update signups set marketing_opt_in = false, status = 'unsubscribed';
    update api_tokens set revoked_at = now() where token_hash = decode(repeat('02', 32), 'hex');
    update library_shares set deleted_at = now(), access = 'people';
    delete from library_share_people;
    select setval('sync_change_seq', 500);
  `);
}, 120_000);
afterEach(async () => { await restored.close(); await before.close(); });

/** The runbook's copy step, which `psql` does there. */
async function copy(skip?: string) {
  await restored.exec("create schema before_restore");
  for (const { table, columns } of COPIES) {
    await restored.exec(`create table before_restore.${table} as select ${columns} from public.${table} with no data`);
    if (table === skip) continue;
    const { rows } = await before.query(`select ${columns} from ${table}`);
    for (const row of rows as Record<string, unknown>[]) {
      const names = Object.keys(row);
      await restored.query(`insert into before_restore.${table} (${names}) values (${names.map((_, i) => `$${i + 1}`)})`, Object.values(row));
    }
  }
}
const one = async (sql: string) => (await restored.query<{ v: unknown }>(sql)).rows.map((r) => r.v);

it("takes back what the restore returned, and leaves the rest", async () => {
  // The share's own people are gone since, so that one empty copy is right here.
  await copy();
  await restored.exec("delete from library_share_people");
  await restored.exec(SQL);

  expect(await one(`select delete_at between now() + interval '23 hours' and now() + interval '25 hours' as v from users where id = '${GONE}'`)).toEqual([true]);
  expect(await one(`select delete_at is null and not marketing_consent as v from users where id = '${KEEP}'`)).toEqual([true]);
  expect(await one("select email || status || marketing_opt_in as v from signups")).toEqual(["keep@example.comunsubscribedfalse"]);
  expect(await one("select count(*)::int as v from email_suppressions")).toEqual([1]);
  expect(await one("select revoked_at is not null as v from api_tokens order by token_hash")).toEqual([false, true]);
  expect(await one("select user_id as v from org_members")).toEqual([KEEP]);
  expect(await one("select access || (deleted_at is not null) as v from library_shares")).toEqual(["peopletrue"]);
  expect(Number((await one("select nextval('sync_change_seq') as v"))[0])).toBeGreaterThan(1500);
  expect(await one("select count(*)::int as v from information_schema.schemata where schema_name = 'before_restore'")).toEqual([0]);
});

it("changes nothing when a copy came out empty", async () => {
  await copy("users");
  await expect(restored.exec(SQL)).rejects.toThrow("before_restore.users is empty");
  await restored.exec("rollback");
  expect(await one("select count(*)::int as v from users where delete_at is null")).toEqual([2]);
});
