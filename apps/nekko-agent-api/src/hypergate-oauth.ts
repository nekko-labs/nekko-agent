import { createHash } from "node:crypto";
import type { Db } from "./db.js";

const ACCESS_TOKEN = /^hga_[A-Za-z0-9_-]{43}$/;

/** The account and app behind a live OAuth access token, or null. Only the token's SHA-256 is stored. */
export async function accessCaller(db: Db, token: string): Promise<{ userId: string; grantId: string; app: { key: string; name: string } } | null> {
  if (!ACCESS_TOKEN.test(token)) return null;
  const { rows } = await db.query<{ user_id: string; id: string; app_key: string; app_name: string }>(
    `select g.user_id, g.id, g.app_key, g.app_name
       from hypergate_oauth_tokens t join hypergate_oauth_grants g on g.id = t.grant_id
      where t.token_hash = $1 and t.kind = 'access' and t.expires_at > now() and g.revoked_at is null`,
    [createHash("sha256").update(token).digest()],
  );
  const row = rows[0];
  return row ? { userId: row.user_id, grantId: row.id, app: { key: row.app_key, name: row.app_name } } : null;
}
