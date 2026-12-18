/** The "stop the updates" link that newsletters and account emails carry. It never stops account or billing email. */
import { randomBytes } from "node:crypto";
import type { Db } from "../db.js";
import { emailHash } from "../retention.js";

/** The address's unused link, made if it has none. `apiUrl` is this API's public address. */
export async function updatesUnsubscribeUrl(db: Db, email: string, apiUrl: string): Promise<string> {
  const hash = emailHash(email);
  const { rows } = await db.query<{ token: string }>(
    "select token from newsletter_unsubscribe_tokens where email_hash = $1 and used_at is null",
    [hash],
  );
  let token = rows[0]?.token;
  if (!token) {
    token = randomBytes(32).toString("base64url");
    await db.query("insert into newsletter_unsubscribe_tokens (email_hash, token) values ($1, $2) on conflict do nothing", [hash, token]);
  }
  return `${apiUrl.replace(/\/$/, "")}/v1/newsletters/unsubscribe?token=${token}`;
}
