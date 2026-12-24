/**
 * Self-serve account management (Floop #4585):
 *   GET  /v1/account/export         – full data export (GDPR Art. 15/20)
 *   GET  /v1/account/profile        – display name, consent state and the app's setup answers
 *   PUT  /v1/account/profile        – update any of them
 *   GET  /v1/account/sessions       – signed-in devices (api_tokens)
 *   DELETE /v1/account/sessions/:id – revoke one token
 *   POST /v1/account/sessions/revoke-others – revoke every other token
 *   POST /v1/account/closure        – start the 14-day grace period
 *   POST /v1/account/closure/cancel – reopen during the grace period
 */

import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { authenticate } from "./auth.js";
import type { Db } from "./db.js";
import type { LifecycleSink } from "./lifecycle-events.js";
import { noLifecycleSink } from "./lifecycle-events.js";
import type { MachineDriver } from "./fly.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POLICY_VERSION = /^[A-Za-z0-9._-]{1,32}$/;

function clean(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/\s+/g, " ");
  return t ? t.slice(0, max) : null;
}

function bool(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  return null;
}

const word = (max: number) => (v: unknown) => typeof v === "string" && v.length <= max && /^[a-z0-9-]+$/.test(v);
const flag = (v: unknown) => typeof v === "boolean";
const colour = (v: unknown) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);

/** The setup answers an account may hold (#4621) and what each may be. Nothing else is stored. */
const SETUP_FIELDS: Record<string, (v: unknown) => boolean> = {
  name: (v) => typeof v === "string" && v.trim() !== "" && v.length <= 60 && !/[\u0000-\u001f]/.test(v),
  uses: (v) => Array.isArray(v) && v.length <= 16 && v.every(word(16)),
  workProfile: word(16),
  firstTimeAI: flag,
  theme: (v) => v === "light" || v === "dark" || v === "system",
  themePreset: word(64),
  accent: colour,
  accent2: colour,
  internet: flag,
  reports: flag,
};

/** The known fields of `v` (null forgets one), or null when it isn't an object or a known field is wrong. Unknown fields are dropped, so a newer app still saves the rest. */
function setupPatch(v: unknown): Record<string, unknown> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: Record<string, unknown> = {};
  for (const [key, valid] of Object.entries(SETUP_FIELDS)) {
    const value = (v as Record<string, unknown>)[key];
    if (value === undefined) continue;
    if (value !== null && !valid(value)) return null;
    out[key] = value;
  }
  return out;
}

/** How many export requests one account may make per hour. */
const EXPORT_RATE: { max: number; timeWindow: number } = { max: 3, timeWindow: 60 * 60 * 1000 };

export interface AccountManagementOptions {
  /** Injected by task A (simulated billing). No-op when not provided. */
  cancelBillingNow?: (userId: string) => Promise<void>;
  /** Destroys cloud machines on account closure. */
  driver?: MachineDriver;
  /** Receives lifecycle events for transactional email. */
  sink?: LifecycleSink;
}

export function registerAccountManagement(
  app: FastifyInstance,
  db: Db,
  opts: AccountManagementOptions = {},
): void {
  const cancelBilling = opts.cancelBillingNow ?? (async () => {});
  const sink = opts.sink ?? noLifecycleSink;

  // --------------------------------------------------------------------- export
  // Rate limiting in-process (same approach as /v1/signups).
  const exportHits = new Map<string, { count: number; resetAt: number }>();
  const exportRateLimited = (userId: string): boolean => {
    const now = Date.now();
    const hit = exportHits.get(userId);
    if (hit && hit.resetAt > now) {
      if (++hit.count > EXPORT_RATE.max) return true;
    } else {
      exportHits.set(userId, { count: 1, resetAt: now + EXPORT_RATE.timeWindow });
      if (exportHits.size > 10_000) for (const [id, h] of exportHits) if (h.resetAt <= now) exportHits.delete(id);
    }
    return false;
  };

  app.get("/v1/account/export", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (exportRateLimited(caller.userId)) return reply.code(429).send({ error: "rate-limited" });

    const [userRow, signupRows, sessionRows, syncDeviceRows, syncUsageRow, machineRows, orgRows, caseRows, referralRow, consentRows, billingDetailRows, subscriptionRows, invoiceRows] = await Promise.all([
      db.query<{
        id: string; email: string; plan: string; display_name: string | null;
        marketing_consent: boolean; product_updates_consent: boolean;
        created_at: Date; referral_code: string | null; referred_at: Date | null;
        delete_at: Date | null; setup_answers: Record<string, unknown> | null;
      }>(
        "select id, email, plan, display_name, marketing_consent, product_updates_consent, created_at, referral_code, referred_at, delete_at, setup_answers from users where id = $1",
        [caller.userId],
      ),
      db.query<{ list: string; status: string; marketing_opt_in: boolean; policy_version: string | null; created_at: Date; consented_at: Date }>(
        "select list, status, marketing_opt_in, policy_version, created_at, consented_at from signups where user_id = $1 order by created_at",
        [caller.userId],
      ),
      db.query<{ id: string; label: string | null; purpose: string | null; created_at: Date; last_used_at: Date | null; device_id: string | null }>(
        "select id, label, purpose, created_at, last_used_at, device_id from api_tokens where user_id = $1 and revoked_at is null and (expires_at is null or expires_at > now()) order by created_at",
        [caller.userId],
      ),
      db.query<{ id: string; label: string; created_at: Date; revoked_at: Date | null }>(
        "select id, label, created_at, revoked_at from sync_devices where user_id = $1 order by created_at",
        [caller.userId],
      ),
      db.query<{ bytes: string }>("select bytes from sync_usage where user_id = $1", [caller.userId]),
      db.query<{ id: string; region: string | null; scope: unknown; created_at: Date; deleted_at: Date | null }>(
        "select id, region, scope, created_at, deleted_at from cloud_machines where user_id = $1 order by created_at",
        [caller.userId],
      ),
      db.query<{ org_id: string; name: string; role: string; added_at: Date }>(
        "select m.org_id, o.name, m.role, m.added_at from org_members m join orgs o on o.id = m.org_id where m.user_id = $1 order by m.added_at",
        [caller.userId],
      ),
      db.query<{ id: string; kind: string; state: string; created_at: Date }>(
        "select id, kind, state, created_at from privacy_cases where user_id = $1 order by created_at",
        [caller.userId],
      ),
      db.query<{ referral_code: string | null; referred_by_email: string | null; referred_at: Date | null }>(
        `select u.referral_code,
                (select r.email from users r where r.id = u.referred_by) as referred_by_email,
                u.referred_at
           from users u where u.id = $1`,
        [caller.userId],
      ),
      db.query<{ kind: string; value: boolean; policy_version: string | null; recorded_at: Date }>(
        "select kind, value, policy_version, recorded_at from consent_history where user_id = $1 order by recorded_at",
        [caller.userId],
      ),
      // Billing details (from migration 0025; empty when billing is not enabled).
      db.query<{
        invoice_name: string | null; invoice_email: string | null; is_company: boolean;
        company_name: string | null; tax_id_type: string | null; tax_id_value: string | null;
        address_line1: string | null; address_city: string | null; address_country: string | null;
      }>(
        `select invoice_name, invoice_email, is_company, company_name, tax_id_type, tax_id_value,
                address_line1, address_city, address_country
           from sim_billing_details where user_id = $1`,
        [caller.userId],
      ).catch(() => ({ rows: [] as never[] })),
      // Subscription (from migration 0025).
      db.query<{
        status: string; plan: string; interval: string;
        trial_ends_at: string | null; current_period_end: string;
        cancel_at_period_end: boolean; created_at: Date;
      }>(
        `select status, plan, interval, trial_ends_at, current_period_end,
                cancel_at_period_end, created_at
           from sim_subscriptions where user_id = $1 and canceled_at is null limit 1`,
        [caller.userId],
      ).catch(() => ({ rows: [] as never[] })),
      // Invoice list (metadata only; not PDFs; user_id may be null post-deletion but export runs before deletion).
      db.query<{
        id: string; number: string | null; status: string;
        total_minor: number; currency: string; paid_at: string | null; created_at: Date;
      }>(
        `select id, number, status, total_minor, currency, paid_at, created_at
           from sim_invoices where user_id = $1 order by created_at desc limit 100`,
        [caller.userId],
      ).catch(() => ({ rows: [] as never[] })),
    ]);

    const user = userRow.rows[0];
    if (!user) return reply.code(404).send({ error: "not-found" });
    // Passkeys: names and dates only. The public keys are not the person's to read and are no use outside this service.
    const passkeyRows = await db.query<{ id: string; name: string; created_at: Date; last_used_at: Date | null }>(
      "select id, name, created_at, last_used_at from passkeys where user_id = $1 order by created_at",
      [caller.userId],
    );

    const doc = {
      exportedAt: new Date().toISOString(),
      account: {
        id: user.id,
        email: user.email,
        plan: user.plan,
        displayName: user.display_name,
        setup: user.setup_answers,
        createdAt: user.created_at,
        closing: user.delete_at ? { deleteAt: user.delete_at } : null,
      },
      consents: {
        marketing: user.marketing_consent,
        productUpdates: user.product_updates_consent,
        history: consentRows.rows.map((r) => ({
          kind: r.kind,
          value: r.value,
          policyVersion: r.policy_version,
          recordedAt: r.recorded_at,
        })),
      },
      signups: signupRows.rows.map((r) => ({
        list: r.list,
        status: r.status,
        marketingOptIn: r.marketing_opt_in,
        policyVersion: r.policy_version,
        createdAt: r.created_at,
        consentedAt: r.consented_at,
      })),
      sessions: sessionRows.rows.map((r) => ({
        id: r.id,
        label: r.label,
        purpose: r.purpose,
        createdAt: r.created_at,
        lastUsedAt: r.last_used_at,
        isCurrent: r.id === caller.tokenId,
        hasSyncDevice: r.device_id !== null,
      })),
      passkeys: passkeyRows.rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at })),
      syncDevices: {
        note: "Synced data is end-to-end encrypted. The ciphertext lives here but your devices hold the only readable copy. The server never has a key.",
        devices: syncDeviceRows.rows.map((r) => ({
          id: r.id,
          label: r.label,
          createdAt: r.created_at,
          revokedAt: r.revoked_at,
        })),
        storedBytes: Number(syncUsageRow.rows[0]?.bytes ?? 0),
      },
      cloudMachines: machineRows.rows.map((r) => ({
        id: r.id,
        region: r.region,
        scope: r.scope,
        createdAt: r.created_at,
        deletedAt: r.deleted_at,
      })),
      orgMemberships: orgRows.rows.map((r) => ({
        orgId: r.org_id,
        name: r.name,
        role: r.role,
        addedAt: r.added_at,
      })),
      privacyCases: caseRows.rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        state: r.state,
        createdAt: r.created_at,
      })),
      referral: referralRow.rows[0]
        ? {
            code: referralRow.rows[0].referral_code,
            referredByEmail: referralRow.rows[0].referred_by_email,
            referredAt: referralRow.rows[0].referred_at,
          }
        : null,
      billing: {
        details: billingDetailRows.rows[0]
          ? {
              invoiceName: billingDetailRows.rows[0].invoice_name,
              invoiceEmail: billingDetailRows.rows[0].invoice_email,
              isCompany: billingDetailRows.rows[0].is_company,
              companyName: billingDetailRows.rows[0].company_name,
              taxIdType: billingDetailRows.rows[0].tax_id_type,
              taxIdValue: billingDetailRows.rows[0].tax_id_value,
              addressLine1: billingDetailRows.rows[0].address_line1,
              city: billingDetailRows.rows[0].address_city,
              country: billingDetailRows.rows[0].address_country,
            }
          : null,
        subscription: subscriptionRows.rows[0]
          ? {
              status: subscriptionRows.rows[0].status,
              plan: subscriptionRows.rows[0].plan,
              interval: subscriptionRows.rows[0].interval,
              trialEndsAt: subscriptionRows.rows[0].trial_ends_at,
              currentPeriodEnd: subscriptionRows.rows[0].current_period_end,
              cancelAtPeriodEnd: subscriptionRows.rows[0].cancel_at_period_end,
              startedAt: subscriptionRows.rows[0].created_at,
            }
          : null,
        invoices: invoiceRows.rows.map((r) => ({
          id: r.id,
          number: r.number,
          status: r.status,
          totalMinor: r.total_minor,
          currency: r.currency,
          paidAt: r.paid_at,
          createdAt: r.created_at,
        })),
      },
    };

    return reply
      .header("content-disposition", `attachment; filename="nekko-account-export-${user.id}.json"`)
      .header("content-type", "application/json; charset=utf-8")
      .header("cache-control", "no-store")
      .send(doc);
  });

  // ------------------------------------------------------------------- profile
  app.get("/v1/account/profile", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    const { rows } = await db.query<{
      display_name: string | null;
      marketing_consent: boolean;
      product_updates_consent: boolean;
      delete_at: Date | null;
      setup_answers: Record<string, unknown> | null;
      created_at: Date;
    }>("select display_name, marketing_consent, product_updates_consent, delete_at, setup_answers, created_at from users where id = $1", [caller.userId]);
    const u = rows[0];
    if (!u) return reply.code(404).send({ error: "not-found" });
    return {
      displayName: u.display_name,
      marketing: u.marketing_consent,
      productUpdates: u.product_updates_consent,
      setup: u.setup_answers,
      createdAt: u.created_at.toISOString(),
      closing: u.delete_at ? { deleteAt: u.delete_at.toISOString() } : null,
    };
  });

  app.put("/v1/account/profile", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    const body = (req.body ?? {}) as Record<string, unknown>;

    // Validate inputs.
    const displayName = "displayName" in body ? clean(body.displayName, 200) : undefined;
    if ("displayName" in body && body.displayName !== null && displayName === null) {
      return reply.code(400).send({ error: "displayName must be a non-empty string or null" });
    }
    const marketing = "marketing" in body ? bool(body.marketing) : undefined;
    if ("marketing" in body && marketing === null) {
      return reply.code(400).send({ error: "marketing must be a boolean" });
    }
    const productUpdates = "productUpdates" in body ? bool(body.productUpdates) : undefined;
    if ("productUpdates" in body && productUpdates === null) {
      return reply.code(400).send({ error: "productUpdates must be a boolean" });
    }
    const policyVersion = clean(body.policyVersion, 32);
    if (body.policyVersion !== undefined && body.policyVersion !== null && (!policyVersion || !POLICY_VERSION.test(policyVersion))) {
      return reply.code(400).send({ error: "invalid policyVersion" });
    }
    const setup = "setup" in body ? setupPatch(body.setup) : undefined;
    if (setup === null) return reply.code(400).send({ error: "invalid setup" });

    if (displayName === undefined && marketing === undefined && productUpdates === undefined && setup === undefined) {
      return reply.code(400).send({ error: "nothing to update" });
    }

    return db.transaction(async (tx) => {
      const { rows } = await tx.query<{ display_name: string | null; marketing_consent: boolean; product_updates_consent: boolean }>(
        "select display_name, marketing_consent, product_updates_consent from users where id = $1 for update",
        [caller.userId],
      );
      const current = rows[0];
      if (!current) return reply.code(404).send({ error: "not-found" });

      const updates: string[] = ["updated_at = now()"];
      const params: unknown[] = [caller.userId];

      if (displayName !== undefined) {
        params.push(displayName);
        updates.push(`display_name = $${params.length}`);
      }
      if (setup !== undefined) {
        // Merged, so an answer left blank on one computer keeps what another gave.
        params.push(JSON.stringify(setup));
        updates.push(`setup_answers = jsonb_strip_nulls(coalesce(setup_answers, '{}'::jsonb) || $${params.length}::jsonb)`);
      }
      if (marketing !== undefined && marketing !== current.marketing_consent) {
        params.push(marketing);
        updates.push(`marketing_consent = $${params.length}`);
        await tx.query(
          "insert into consent_history (user_id, kind, value, policy_version) values ($1, 'marketing', $2, $3)",
          [caller.userId, marketing, policyVersion ?? null],
        );
      }
      // The same address may also have agreed on a signup form: off means off there too, even when the account was already off.
      if (marketing === false) {
        await tx.query(
          "update signups set marketing_opt_in = false, updated_at = now() where marketing_opt_in and lower(email) = (select lower(email) from users where id = $1)",
          [caller.userId],
        );
      }
      if (productUpdates !== undefined && productUpdates !== current.product_updates_consent) {
        params.push(productUpdates);
        updates.push(`product_updates_consent = $${params.length}`);
        await tx.query(
          "insert into consent_history (user_id, kind, value, policy_version) values ($1, 'product_updates', $2, $3)",
          [caller.userId, productUpdates, policyVersion ?? null],
        );
      }

      await tx.query(`update users set ${updates.join(", ")} where id = $1`, params);

      const { rows: updated } = await tx.query<{ display_name: string | null; marketing_consent: boolean; product_updates_consent: boolean; delete_at: Date | null; setup_answers: Record<string, unknown> | null }>(
        "select display_name, marketing_consent, product_updates_consent, delete_at, setup_answers from users where id = $1",
        [caller.userId],
      );
      const u = updated[0];
      return {
        displayName: u.display_name,
        marketing: u.marketing_consent,
        productUpdates: u.product_updates_consent,
        setup: u.setup_answers,
        closing: u.delete_at ? { deleteAt: u.delete_at.toISOString() } : null,
      };
    });
  });

  // ------------------------------------------------------------------ sessions
  app.get("/v1/account/sessions", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    const { rows } = await db.query<{
      id: string;
      label: string | null;
      purpose: string | null;
      created_at: Date;
      last_used_at: Date | null;
      device_id: string | null;
    }>(
      "select id, label, purpose, created_at, last_used_at, device_id from api_tokens where user_id = $1 and revoked_at is null and (expires_at is null or expires_at > now()) order by created_at desc",
      [caller.userId],
    );
    return {
      sessions: rows.map((r) => ({
        id: r.id,
        label: r.label,
        purpose: r.purpose,
        createdAt: r.created_at,
        lastUsedAt: r.last_used_at,
        isCurrent: r.id === caller.tokenId,
        hasSyncDevice: r.device_id !== null,
      })),
    };
  });

  app.delete("/v1/account/sessions/:id", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) return reply.code(400).send({ error: "invalid id" });
    // Cannot revoke the calling token this way (use DELETE /v1/auth/session for sign-out).
    if (id === caller.tokenId) return reply.code(409).send({ error: "cannot-revoke-current-session", message: "Use DELETE /v1/auth/session to sign out this device." });
    const { rows } = await db.query(
      "update api_tokens set revoked_at = now() where id = $1 and user_id = $2 and revoked_at is null returning id",
      [id, caller.userId],
    );
    if (!rows.length) return reply.code(404).send({ error: "not-found" });
    return reply.code(204).send();
  });

  app.post("/v1/account/sessions/revoke-others", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    const { rows } = await db.query<{ id: string }>(
      "update api_tokens set revoked_at = now() where user_id = $1 and id <> $2 and revoked_at is null returning id",
      [caller.userId, caller.tokenId],
    );
    // Browsers that remember this account on shared files' pages (they read, and never held an account token).
    await db.query("delete from share_visitors where user_id = $1", [caller.userId]);
    return { revoked: rows.length };
  });

  // ------------------------------------------------------------------ closure
  app.post("/v1/account/closure", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });

    // Check not already closing.
    const { rows: existing } = await db.query<{ delete_at: Date | null }>(
      "select delete_at from users where id = $1",
      [caller.userId],
    );
    if (!existing[0]) return reply.code(404).send({ error: "not-found" });
    if (existing[0].delete_at) {
      return reply.code(409).send({ error: "already-closing", deleteAt: existing[0].delete_at });
    }

    // 1. Cancel billing immediately.
    try {
      await cancelBilling(caller.userId);
    } catch (e) {
      req.log.error({ err: String(e) }, "account closure: billing cancellation failed");
      return reply.code(502).send({ error: "billing-cancel-failed" });
    }

    // 2. Destroy cloud machines.
    if (opts.driver) {
      const { rows: machines } = await db.query<{ provider_ref: string; deleted_at: Date | null }>(
        "select provider_ref, deleted_at from cloud_machines where user_id = $1 and provider_ref is not null",
        [caller.userId],
      );
      for (const m of machines) {
        if (m.deleted_at) continue;
        try {
          await opts.driver.destroy(m.provider_ref);
        } catch (e) {
          req.log.error({ err: String(e) }, "account closure: machine teardown failed");
          return reply.code(502).send({ error: "machine-teardown-failed" });
        }
      }
      await db.query(
        "update cloud_machines set deleted_at = now() where user_id = $1 and deleted_at is null",
        [caller.userId],
      );
    }

    // 3. Revoke every device token (signs out everywhere).
    await db.query("update api_tokens set revoked_at = now() where user_id = $1 and revoked_at is null", [caller.userId]);
    await db.query("delete from share_visitors where user_id = $1", [caller.userId]);

    // 4. Mark the account closing with delete_at = now + 14 days.
    const deleteAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
    await db.query("update users set delete_at = $2 where id = $1", [caller.userId, deleteAt]);

    // 5. Raise lifecycle event.
    await sink({ kind: "account_closing", userId: caller.userId, email: caller.email, key: caller.userId, data: { deleteAt: deleteAt.toISOString() } }).catch(() => {});

    return reply.code(200).send({ deleteAt: deleteAt.toISOString() });
  });

  app.post("/v1/account/closure/cancel", async (req, reply) => {
    const caller = await authenticate(db, req, "*");
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });

    const { rows } = await db.query<{ delete_at: Date | null }>(
      "update users set delete_at = null where id = $1 and delete_at is not null returning id",
      [caller.userId],
    );
    if (!rows.length) return reply.code(409).send({ error: "not-closing" });

    await sink({ kind: "account_reopened", userId: caller.userId, email: caller.email, key: caller.userId }).catch(() => {});
    return reply.code(204).send();
  });
}

/** Hard-delete accounts whose grace period has expired. Call from an hourly job. */
export async function sweepClosedAccounts(
  db: Db,
  del: { driver?: MachineDriver; deleteAuthUser?: (subject: string) => Promise<void> },
  sink: LifecycleSink = noLifecycleSink,
  log: (msg: string) => void = console.log,
): Promise<number> {
  // Find accounts past their delete_at.
  const { rows } = await db.query<{ id: string; email: string; auth_subject: string | null }>(
    "select id, email, auth_subject from users where delete_at is not null and delete_at <= now() order by delete_at limit 50",
    [],
  );
  let deleted = 0;
  for (const user of rows) {
    try {
      // Capture email before deletion.
      const email = user.email;
      const userId = user.id;

      // Raise event before the row goes.
      await sink({ kind: "account_deleted", userId, email, key: userId }).catch(() => {});

      // Destroy cloud machines.
      if (del.driver) {
        const { rows: machines } = await db.query<{ provider_ref: string }>(
          "select provider_ref from cloud_machines where user_id = $1 and provider_ref is not null and deleted_at is null",
          [userId],
        );
        for (const m of machines) {
          await del.driver.destroy(m.provider_ref).catch(() => {});
        }
      }

      // Delete the user row (cascades to tokens, sync data, machine rows, etc.)
      // Invoices (from migration 0025) use ON DELETE SET NULL so they survive.
      await db.transaction(async (tx) => {
        const { rows: check } = await tx.query<{ email: string }>(
          "select email from users where id = $1 and delete_at is not null and delete_at <= now() for update",
          [userId],
        );
        if (!check[0]) return; // already deleted or not yet past deadline
        const emailHash = createHash("sha256").update(check[0].email.trim().toLowerCase(), "utf8").digest("hex");
        await tx.query("insert into email_suppressions (email_hash) values ($1) on conflict do nothing", [emailHash]);
        await tx.query("delete from signups where user_id = $1 or lower(email) = lower($2)", [userId, check[0].email]);
        if (user.auth_subject) {
          await tx.query("insert into pending_auth_deletions (auth_subject) values ($1) on conflict do nothing", [user.auth_subject]);
        }
        // Queue a prefix-delete for all of this account's sealed files before the cascade
        // removes the sync_blobs rows. The purge job calls deletePrefix(userId) to clean
        // the object store; the prefix key has no slash so the purge distinguishes it from
        // per-blob keys.
        await tx.query(
          "insert into sync_blob_deletes (key) values ($1) on conflict (key) do nothing",
          [userId],
        );
        await tx.query("delete from users where id = $1", [userId]);
      });

      // Retry Supabase auth deletion.
      if (user.auth_subject && del.deleteAuthUser) {
        await del.deleteAuthUser(user.auth_subject).catch(() => {});
      }

      log(`account hard-deleted after grace period: ${userId}`);
      deleted++;
    } catch (e) {
      log(`account sweep failed for ${user.id}: ${String(e).slice(0, 200)}`);
    }
  }
  return deleted;
}
