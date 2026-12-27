/**
 * Staff-only internal dashboard routes (/v1/staff/...).
 * Decision 0153. Issue #4308.
 *
 * All routes:
 * - Require a valid nk_ bearer token (via authenticate).
 * - Return 404 to non-staff (masks the section's existence).
 * - Write Cache-Control: no-store.
 * - Write an audit log entry for every view of personal data, export, invite,
 *   reply, send, or settings change. See auditLog() helper.
 *
 * Admin-only routes require staff_members.role = 'admin'.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { authenticate } from "./auth.js";
import type { Db } from "./db.js";
import type { Mailer, Email } from "./confirmations.js";
import { escape, isRetryable, unsubscribeHeaders } from "./confirmations.js";
import { COMPANY_ADDRESS } from "./emails/layout.js";
import { ART, nightEmail, styleMarkdown } from "./emails/night.js";
import { updatesUnsubscribeUrl } from "./emails/unsubscribe.js";
import type { VapidConfig } from "./push.js";
import { emailHash } from "./push.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** True when `userId` is any verified staff member. */
async function isStaff(db: Db, userId: string): Promise<boolean> {
  const { rows } = await db.query(
    "select 1 from staff_members sm join users u on u.id = sm.user_id where sm.user_id = $1 and u.email_verified = true",
    [userId],
  );
  return rows.length > 0;
}

/** True when `userId` is a staff member with role = 'admin', or when their email is listed in `adminEmails`. */
async function isAdmin(db: Db, userId: string, adminEmails?: Set<string>): Promise<boolean> {
  const { rows } = await db.query<{ role: string; email: string }>(
    "select sm.role, u.email from staff_members sm join users u on u.id = sm.user_id where sm.user_id = $1 and u.email_verified = true",
    [userId],
  );
  if (!rows.length) return false;
  if (rows[0].role === "admin") return true;
  return adminEmails != null && adminEmails.has(rows[0].email.toLowerCase());
}

/** Writes one row to staff_audit_log. Never throws: audit failures must not block the response. */
async function auditLog(
  db: Db,
  actorId: string,
  action: string,
  targetKind?: string,
  targetId?: string,
  detail?: Record<string, unknown>,
): Promise<void> {
  try {
    await db.query(
      `insert into staff_audit_log (actor_id, action, target_kind, target_id, detail)
       values ($1, $2, $3, $4, $5::jsonb)`,
      [actorId, action, targetKind ?? null, targetId ?? null, JSON.stringify(detail ?? {})],
    );
  } catch {
    // Audit failures must never surface to the caller.
  }
}

/** Clamps a number to [1, max]. */
const clamp = (n: unknown, max: number, def: number): number => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.max(1, Math.min(max, v)) : def;
};

/** True for a syntactically valid email address (basic check, no regex to avoid ReDoS). */
function isEmail(s: unknown): s is string {
  if (typeof s !== "string" || s.length > 320) return false;
  const at = s.indexOf("@");
  return at > 0 && at === s.lastIndexOf("@") && s.slice(at + 1).includes(".");
}

/** UUID v4 regex. */
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const isUuid = (s: unknown): s is string => typeof s === "string" && UUID.test(s);

/** A list's place, "<time>:<id>". The time holds colons itself, so the id is what follows the last one. */
const cursorOf = (at: unknown, id: string) => `${at instanceof Date ? at.toISOString() : String(at)}:${id}`;
function readCursor(raw: string): { at: string; id: string } | null {
  const cut = String(raw).lastIndexOf(":");
  const at = String(raw).slice(0, cut);
  const id = String(raw).slice(cut + 1);
  return /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?$/.test(at) && !Number.isNaN(Date.parse(at)) && isUuid(id) ? { at, id } : null;
}

// ---------------------------------------------------------------------------
// Minimal safe Markdown-to-HTML for newsletter emails
// ---------------------------------------------------------------------------

function mdToHtml(md: string): string {
  const lines = md.split("\n");
  const out: string[] = [];
  let inList = false;
  let inPara = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Headings
    const h = line.match(/^(#{1,3})\s+(.*)/);
    if (h) {
      if (inPara) { out.push("</p>"); inPara = false; }
      if (inList) { out.push("</ul>"); inList = false; }
      const level = h[1].length;
      out.push(`<h${level}>${inlineHtml(h[2])}</h${level}>`);
      continue;
    }
    // Bullet list
    const li = line.match(/^[-*]\s+(.*)/);
    if (li) {
      if (inPara) { out.push("</p>"); inPara = false; }
      if (!inList) { out.push("<ul>"); inList = true; }
      out.push(`<li>${inlineHtml(li[1])}</li>`);
      continue;
    }
    // Horizontal rule
    if (/^---+$/.test(line.trim())) {
      if (inPara) { out.push("</p>"); inPara = false; }
      if (inList) { out.push("</ul>"); inList = false; }
      out.push("<hr>");
      continue;
    }
    // Blank line
    if (!line.trim()) {
      if (inPara) { out.push("</p>"); inPara = false; }
      if (inList) { out.push("</ul>"); inList = false; }
      continue;
    }
    // Regular paragraph text
    if (inList) { out.push("</ul>"); inList = false; }
    if (!inPara) { out.push("<p>"); inPara = true; } else { out.push(/ {2}$/.test(lines[i - 1]) ? "<br>" : " "); } // two trailing spaces: a line break
    out.push(inlineHtml(line));
  }
  if (inPara) out.push("</p>");
  if (inList) out.push("</ul>");
  return out.join("\n");
}

/** Renders inline Markdown in a single line to safe HTML. */
function inlineHtml(text: string): string {
  // Escape HTML first, then restore our own safe tags
  const esc = escape(text);
  return esc
    // **bold**
    .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")
    // *italic*
    .replace(/\*(.*?)\*/g, "<em>$1</em>")
    // [text](url) - only http/https links
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, (_, t, u) => {
      const safeUrl = u.replace(/['"><]/g, "");
      return `<a href="${safeUrl}">${t}</a>`;
    })
    // `code` - strip inline code for email safety
    .replace(/`([^`]+)`/g, "<code>$1</code>");
}

/** The SHA-256 of an address column, as `emailHash` makes it. convert_to, because a cast to bytea fails on a backslash. */
const hashSql = (column: string) => `encode(sha256(convert_to(lower(${column}), 'UTF8')), 'hex')`;

/** Everyone who agreed to marketing email and still does: confirmed signups, verified guests and open accounts, minus suppressed addresses. */
const AUDIENCE_SQL = `
  select email from signups
   where marketing_opt_in = true and status in ('confirmed', 'invited', 'joined')
     and not exists (select 1 from email_suppressions where email_hash = ${hashSql("signups.email")})
  union all
  select email from library_guests
   where product_updates_at is not null and consent_version = 'guest-updates-v1'
     and not exists (select 1 from email_suppressions where email_hash = ${hashSql("library_guests.email")})
  union all
  select email from users
   where marketing_consent = true and delete_at is null
     and not exists (select 1 from email_suppressions where email_hash = ${hashSql("users.email")})`;

/** A newsletter in the customer email design. The plain version is the Markdown itself, which reads fine and keeps its links. */
function newsletterEmailBody(
  subject: string,
  bodyMd: string,
  unsubscribeUrl: string,
  postalAddress: string,
): { html: string; text: string } {
  return nightEmail({
    preview: subject,
    art: ART.building,
    title: subject,
    body: [{ html: styleMarkdown(mdToHtml(bodyMd)), text: bodyMd.trim() }],
    why: "You're getting this because you asked for Nekko Agent updates.",
    unsubscribe: { url: unsubscribeUrl },
    address: postalAddress,
    align: "top",
  });
}

// ---------------------------------------------------------------------------
// Screenshot URL signing
// ---------------------------------------------------------------------------

const SCREENSHOT_TTL_SECONDS = 300; // 5 minutes

function signScreenshotUrl(feedbackId: string, position: number, signingKey: string): { url: string; expiresAt: string; params: URLSearchParams } {
  const exp = Math.floor(Date.now() / 1000) + SCREENSHOT_TTL_SECONDS;
  const data = `${feedbackId}:${position}:${exp}`;
  const sig = createHmac("sha256", signingKey).update(data).digest("hex");
  const params = new URLSearchParams({ sig, exp: String(exp) });
  return { url: `${params}`, expiresAt: new Date(exp * 1000).toISOString(), params };
}

function verifyScreenshotSig(feedbackId: string, position: number, sig: string, exp: string, signingKey: string): boolean {
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum <= Math.floor(Date.now() / 1000)) return false;
  const data = `${feedbackId}:${position}:${expNum}`;
  const expected = createHmac("sha256", signingKey).update(data).digest();
  try {
    const given = Buffer.from(sig, "hex");
    return given.length === expected.length && timingSafeEqual(given, expected);
  } catch { return false; }
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface TeamDashboardOptions {
  mailer?: Mailer;
  publicUrl?: string;
  screenshotSigningKey?: string;
  /** Emails whose owners are always admin regardless of `staff_members.role`. Sourced from NEKKO_ADMIN_EMAILS. */
  adminEmails?: string[];
  vapid?: VapidConfig;
  /** Postal address line to include in newsletter footers (required by law). */
  postalAddress?: string;
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerTeamDashboard(app: FastifyInstance, db: Db, opts: TeamDashboardOptions = {}): void {
  const publicUrl = (opts.publicUrl ?? "https://nekko-agent-api.fly.dev").replace(/\/$/, "");
  const postalAddress = opts.postalAddress ?? COMPANY_ADDRESS;
  const adminEmailSet = new Set((opts.adminEmails ?? []).map((e) => e.toLowerCase()));

  // All routes in this module return no-store and require authentication.
  app.addHook("onRequest", async (_req, reply) => {
    reply.header("cache-control", "no-store");
  });

  // -------------------------------------------------------------------------
  // Overview
  // -------------------------------------------------------------------------

  app.get("/v1/staff/overview", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const { rows: signupCounts } = await db.query<{
      signups_today: string; signups_7: string; signups_30: string;
      signups_prev7: string; signups_prev30: string;
    }>(
      `select
         count(*) filter (where status = 'confirmed' and confirmed_at >= current_date)::text as signups_today,
         count(*) filter (where status = 'confirmed' and confirmed_at >= now() - interval '7 days')::text as signups_7,
         count(*) filter (where status = 'confirmed' and confirmed_at >= now() - interval '30 days')::text as signups_30,
         count(*) filter (where status = 'confirmed' and confirmed_at between now() - interval '14 days' and now() - interval '7 days')::text as signups_prev7,
         count(*) filter (where status = 'confirmed' and confirmed_at between now() - interval '60 days' and now() - interval '30 days')::text as signups_prev30
       from signups`,
      [],
    );

    const { rows: a } = await db.query<{
      accounts_today: string; accounts_7: string; accounts_30: string;
      accounts_prev7: string; accounts_prev30: string;
    }>(
      `select
         count(*) filter (where created_at >= current_date)::text as accounts_today,
         count(*) filter (where created_at >= now() - interval '7 days')::text as accounts_7,
         count(*) filter (where created_at >= now() - interval '30 days')::text as accounts_30,
         count(*) filter (where created_at between now() - interval '14 days' and now() - interval '7 days')::text as accounts_prev7,
         count(*) filter (where created_at between now() - interval '60 days' and now() - interval '30 days')::text as accounts_prev30
       from users`,
      [],
    );

    const { rows: misc } = await db.query<{ feedback_open: string; privacy_open: string }>(
      `select
         (select count(*) from feedback f left join feedback_triage ft on ft.feedback_id = f.id where coalesce(ft.status, 'new') <> 'closed')::text as feedback_open,
         (select count(*) from privacy_cases where state <> 'closed')::text as privacy_open`,
      [],
    );

    const trend = (cur: number, prev: number) => cur > prev ? "up" : cur < prev ? "down" : "flat";
    const sc = signupCounts[0] ?? {} as (typeof signupCounts)[0];
    const sa = a[0] ?? {} as (typeof a)[0];
    const sm = misc[0] ?? {} as (typeof misc)[0];

    return {
      waitlistSignups: { today: Number(sc.signups_today || 0), days7: Number(sc.signups_7 || 0), days30: Number(sc.signups_30 || 0) },
      accountsCreated: { today: Number(sa.accounts_today || 0), days7: Number(sa.accounts_7 || 0), days30: Number(sa.accounts_30 || 0) },
      feedbackOpen: Number(sm.feedback_open || 0),
      privacyCasesOpen: Number(sm.privacy_open || 0),
      trends: {
        waitlistSignups: { days7: trend(Number(sc.signups_7 || 0), Number(sc.signups_prev7 || 0)), days30: trend(Number(sc.signups_30 || 0), Number(sc.signups_prev30 || 0)) },
        accountsCreated: { days7: trend(Number(sa.accounts_7 || 0), Number(sa.accounts_prev7 || 0)), days30: trend(Number(sa.accounts_30 || 0), Number(sa.accounts_prev30 || 0)) },
      },
    };
  });

  // -------------------------------------------------------------------------
  // Waitlist / signups
  // -------------------------------------------------------------------------

  app.get("/v1/staff/signups", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const q = req.query as Record<string, string>;
    const limit = clamp(q.limit, 100, 50);
    const list = q.list || "beta";
    const params: unknown[] = [list, limit + 1];
    const filters: string[] = ["list = $1"];
    if (q.status) { filters.push(`status = $${params.push(q.status)}`); }
    if (q.marketing === "true") { filters.push("marketing_opt_in = true"); }
    if (q.q) { filters.push(`lower(email) like lower($${params.push(q.q.slice(0, 100) + "%")})`); }

    // The cursor holds milliseconds, so the order does too; otherwise rows saved together are skipped.
    if (q.cursor) {
      const at = readCursor(q.cursor);
      if (!at) return reply.code(400).send({ error: "bad-cursor" });
      filters.push(`(date_trunc('milliseconds', created_at), id) < ($${params.push(at.at)}::timestamptz, $${params.push(at.id)}::uuid)`);
    }

    const where = "where " + filters.join(" and ");
    const { rows } = await db.query<{
      id: string; email: string; name: string | null; list: string; status: string;
      source: string | null; marketing_opt_in: boolean;
      confirmed_at: string | null; invited_at: string | null; created_at: string;
    }>(
      `select id, email, name, list, status, source, marketing_opt_in,
              confirmed_at, invited_at, created_at
       from signups ${where} order by date_trunc('milliseconds', created_at) desc, id desc limit $2`,
      params,
    );

    const { rows: tot } = await db.query<{ n: string }>(`select count(*)::text as n from signups where list = $1`, [list]);
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];

    return {
      rows: page,
      nextCursor: hasMore && last ? cursorOf(last.created_at, last.id) : null,
      total: Number(tot[0]?.n ?? 0),
    };
  });

  app.get("/v1/staff/signups/csv", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    // Rate limit: 10 exports per staff member per hour (tracked in audit log count)
    const { rows: recent } = await db.query<{ n: string }>(
      `select count(*)::text as n from staff_audit_log
       where actor_id = $1 and action = 'export_signups' and created_at > now() - interval '1 hour'`,
      [caller.userId],
    );
    if (Number(recent[0]?.n ?? 0) >= 10) return reply.code(429).send({ error: "rate-limited" });

    const { rows } = await db.query<{
      email: string; name: string | null; status: string; source: string | null;
      marketing_opt_in: boolean; confirmed_at: string | null; invited_at: string | null; created_at: string;
    }>(
      `select email, name, status, source, marketing_opt_in, confirmed_at, invited_at, created_at
       from signups
       where marketing_opt_in = true or status in ('invited', 'joined')
       order by created_at desc`,
      [],
    );

    await auditLog(db, caller.userId, "export_signups");

    const header = "email,name,status,source,marketing_opt_in,confirmed_at,invited_at,created_at";
    const csvEsc = (v: string | null | boolean) => {
      if (v === null || v === undefined) return "";
      // Names and addresses are typed by strangers: a leading quote keeps a spreadsheet from running one as a formula.
      const s = String(v).replace(/^(?=[=+\-@\t\r])/, "'");
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = rows.map((r) =>
      [r.email, r.name, r.status, r.source, r.marketing_opt_in, r.confirmed_at, r.invited_at, r.created_at].map(csvEsc).join(","),
    );
    const date = new Date().toISOString().slice(0, 10);
    reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="nekko-signups-${date}.csv"`);
    return [header, ...lines].join("\r\n");
  });

  app.post("/v1/staff/signups/invite", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    // Rate limit: 10 per staff member per minute
    const { rows: rl } = await db.query<{ n: string }>(
      `select count(*)::text as n from staff_audit_log
       where actor_id = $1 and action = 'send_invite' and created_at > now() - interval '1 minute'`,
      [caller.userId],
    );
    if (Number(rl[0]?.n ?? 0) >= 10) return reply.code(429).send({ error: "rate-limited" });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const ids = body.ids;
    if (!Array.isArray(ids) || ids.length === 0) return reply.code(400).send({ error: "no-ids" });
    if (ids.length > 500) return reply.code(400).send({ error: "too-many-ids" });

    const errors: { id: unknown; reason: string }[] = [];
    const validIds: string[] = [];
    for (const id of ids) {
      if (!isUuid(id)) { errors.push({ id, reason: "invalid-uuid" }); }
      else { validIds.push(id); }
    }

    if (!validIds.length) return reply.code(200).send({ invited: 0, skipped: 0, errors });

    // Update status to 'invited' for confirmed signups only
    const { rows: updated } = await db.query<{ id: string; email: string }>(
      `update signups set status = 'invited', invited_at = now(), updated_at = now()
       where id = any($1::uuid[]) and status = 'confirmed'
       returning id, email`,
      [validIds],
    );

    const invited = updated.length;
    const skipped = validIds.length - invited - errors.filter((e) => validIds.includes(String(e.id))).length;

    if (updated.length) {
      // Add to invite_allow_list
      for (const row of updated) {
        await db.query(
          `insert into invite_allow_list (email, invited_by) values ($1, $2)
           on conflict (lower(email)) do nothing`,
          [row.email, caller.userId],
        ).catch(() => {});
      }

      // Send invite emails
      await auditLog(db, caller.userId, "send_invite", "signup", undefined, {
        count: invited,
        email_hashes: updated.map((r) => emailHash(r.email)),
      });

      if (opts.mailer) {
        const mailer = opts.mailer;
        await Promise.all(updated.map((row) => sendInviteEmail(mailer, row.email, publicUrl).catch(() => {})));
      }
    }

    return { invited, skipped: Math.max(0, skipped), errors };
  });

  // -------------------------------------------------------------------------
  // Users
  // -------------------------------------------------------------------------

  app.get("/v1/staff/users", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const q = req.query as Record<string, string>;
    const limit = clamp(q.limit, 100, 50);
    const params: unknown[] = [limit + 1];
    const filters: string[] = ["u.email_verified = true"];
    if (q.plan) { filters.push(`u.plan = $${params.push(q.plan)}`); }
    if (q.q) { filters.push(`lower(u.email) like lower($${params.push(q.q.slice(0, 100) + "%")})`); }
    if (q.cursor) {
      const at = readCursor(q.cursor);
      if (!at) return reply.code(400).send({ error: "bad-cursor" });
      filters.push(`(date_trunc('milliseconds', u.created_at), u.id) < ($${params.push(at.at)}::timestamptz, $${params.push(at.id)}::uuid)`);
    }

    const where = "where " + filters.join(" and ");
    const { rows } = await db.query<{
      id: string; email: string; plan: string; created_at: string;
      last_seen_at: string | null; devices_count: string; last_country: string | null;
    }>(
      `select u.id, u.email, u.plan, u.created_at,
              coalesce(u.last_seen_at, (select max(last_used_at) from api_tokens where user_id = u.id)) as last_seen_at,
              (select count(*)::text from api_tokens where user_id = u.id and revoked_at is null) as devices_count,
              u.last_country
       from users u ${where} order by date_trunc('milliseconds', u.created_at) desc, u.id desc limit $1`,
      params,
    );

    const { rows: tot } = await db.query<{ n: string }>("select count(*)::text as n from users where email_verified = true", []);
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];

    return {
      rows: page.map((r) => ({
        ...r,
        devices_count: Number(r.devices_count),
        ...(r.last_country ? { country: r.last_country } : {}),
        last_country: undefined,
      })),
      nextCursor: hasMore && last ? cursorOf(last.created_at, last.id) : null,
      total: Number(tot[0]?.n ?? 0),
    };
  });

  app.get("/v1/staff/users/:id", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const { id } = req.params as { id: string };
    if (!isUuid(id)) return reply.code(404).send({ error: "not-found" });

    const { rows } = await db.query<{
      id: string; email: string; plan: string; created_at: string;
      last_seen_at: string | null; devices_count: string; last_country: string | null;
    }>(
      `select u.id, u.email, u.plan, u.created_at,
              coalesce(u.last_seen_at, (select max(last_used_at) from api_tokens where user_id = u.id)) as last_seen_at,
              (select count(*)::text from api_tokens where user_id = u.id and revoked_at is null) as devices_count,
              u.last_country
       from users u where u.id = $1`,
      [id],
    );
    if (!rows.length) return reply.code(404).send({ error: "not-found" });

    const { rows: inviteRows } = await db.query(
      "select 1 from signups where lower(email) = lower($1) and status = 'invited'",
      [rows[0].email],
    );

    // Audit entries: only this actor's entries for this target
    const { rows: audit } = await db.query<{ action: string; actor: string; at: string }>(
      `select sal.action, u.email as actor, sal.created_at as at
       from staff_audit_log sal join users u on u.id = sal.actor_id
       where sal.actor_id = $1 and sal.target_kind = 'user' and sal.target_id = $2
       order by sal.created_at desc limit 50`,
      [caller.userId, id],
    );

    await auditLog(db, caller.userId, "view_user", "user", id);

    const r = rows[0];
    return {
      id: r.id,
      email: r.email,
      plan: r.plan,
      created_at: r.created_at,
      last_seen_at: r.last_seen_at,
      devices_count: Number(r.devices_count),
      ...(r.last_country ? { country: r.last_country } : {}),
      has_pending_invite: inviteRows.length > 0,
      audit,
    };
  });

  app.post("/v1/staff/users/:id/resend-invite", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const { id } = req.params as { id: string };
    if (!isUuid(id)) return reply.code(404).send({ error: "not-found" });

    const { rows } = await db.query<{ email: string }>("select email from users where id = $1", [id]);
    if (!rows.length) return reply.code(404).send({ error: "not-found" });

    const { rows: inviteRows } = await db.query(
      "select 1 from signups where lower(email) = lower($1) and status = 'invited'",
      [rows[0].email],
    );
    if (!inviteRows.length) return reply.code(409).send({ error: "not-invited" });

    await auditLog(db, caller.userId, "send_invite", "user", id);
    if (opts.mailer) {
      await sendInviteEmail(opts.mailer, rows[0].email, publicUrl).catch(() => {});
    }
    return { sent: true };
  });

  // -------------------------------------------------------------------------
  // Feedback triage
  // -------------------------------------------------------------------------

  app.get("/v1/staff/feedback", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const q = req.query as Record<string, string>;
    const limit = clamp(q.limit, 100, 50);
    const params: unknown[] = [limit + 1];
    const filters: string[] = [];
    const triageStatus = q.status;
    if (triageStatus) { filters.push(`coalesce(ft.status, 'new') = $${params.push(triageStatus)}`); }
    if (q.assignee === "me") { filters.push(`ft.assignee_id = $${params.push(caller.userId)}`); }
    else if (q.assignee === "unassigned") { filters.push("ft.assignee_id is null"); }
    else if (q.assignee && isUuid(q.assignee)) { filters.push(`ft.assignee_id = $${params.push(q.assignee)}`); }
    if (q.cursor) {
      const at = readCursor(q.cursor);
      if (!at) return reply.code(400).send({ error: "bad-cursor" });
      filters.push(`(f.received_on::text, f.id) < ($${params.push(at.at)}, $${params.push(at.id)}::uuid)`);
    }
    const where = filters.length ? "where " + filters.join(" and ") : "";

    const { rows } = await db.query<{
      id: string; received_on: string; app: string | null; app_version: string | null;
      message_preview: string; status: string; assignee_id: string | null; has_screenshots: boolean;
      source: string | null; feature: string | null; details: Record<string, unknown> | null;
    }>(
      `select f.id, f.received_on::text,
              f.app_info->>'app' as app,
              f.app_info->>'version' as app_version,
              f.source, f.feature, f.details,
              left(f.message, 60) as message_preview,
              coalesce(ft.status, 'new') as status,
              ft.assignee_id,
              exists(select 1 from feedback_screenshots fs where fs.feedback_id = f.id) as has_screenshots
       from feedback f
       left join feedback_triage ft on ft.feedback_id = f.id
       ${where} order by f.received_on desc, f.id desc limit $1`,
      params,
    );

    const { rows: tot } = await db.query<{ n: string }>("select count(*)::text as n from feedback", []);
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];

    return {
      rows: page,
      nextCursor: hasMore && last ? cursorOf(last.received_on, last.id) : null,
      total: Number(tot[0]?.n ?? 0),
    };
  });

  app.get("/v1/staff/feedback/:id", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const { id } = req.params as { id: string };
    if (!isUuid(id)) return reply.code(404).send({ error: "not-found" });

    const { rows } = await db.query<{
      id: string; received_on: string; message: string; app_info: Record<string, unknown> | null;
      source: string | null; feature: string | null; details: Record<string, unknown> | null;
      status: string; assignee_id: string | null; internal_notes: string | null; contact_email: string | null;
    }>(
      `select f.id, f.received_on::text, f.message, f.app_info, f.source, f.feature, f.details,
              coalesce(ft.status, 'new') as status,
              ft.assignee_id, ft.internal_notes, ft.contact_email
       from feedback f left join feedback_triage ft on ft.feedback_id = f.id
       where f.id = $1`,
      [id],
    );
    if (!rows.length) return reply.code(404).send({ error: "not-found" });

    const { rows: screenshots } = await db.query<{ position: number; type: string }>(
      "select position, type from feedback_screenshots where feedback_id = $1 order by position",
      [id],
    );

    const { rows: replies } = await db.query<{
      id: string; sent_to: string; sent_by_email: string; subject: string | null; sent_at: string;
    }>(
      `select fr.id, fr.sent_to, u.email as sent_by_email, fr.subject, fr.sent_at::text
       from feedback_replies fr left join users u on u.id = fr.sent_by
       where fr.feedback_id = $1 order by fr.sent_at`,
      [id],
    );

    const r = rows[0];
    return {
      id: r.id,
      received_on: r.received_on,
      message: r.message,
      app_info: r.app_info,
      status: r.status,
      assignee_id: r.assignee_id,
      internal_notes: r.internal_notes,
      contact_email: r.contact_email,
      screenshots: screenshots.map((s) => ({ position: s.position, type: s.type })),
      replies: replies.map((rep) => ({
        id: rep.id,
        sent_to: rep.sent_to,
        sent_by: rep.sent_by_email,
        subject: rep.subject,
        sent_at: rep.sent_at,
      })),
    };
  });

  app.get("/v1/staff/feedback/:id/screenshots/:position/url", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const { id, position: posStr } = req.params as { id: string; position: string };
    const position = Number(posStr);
    if (!isUuid(id) || !Number.isInteger(position)) return reply.code(404).send({ error: "not-found" });

    const { rows } = await db.query(
      "select 1 from feedback_screenshots where feedback_id = $1 and position = $2",
      [id, position],
    );
    if (!rows.length) return reply.code(404).send({ error: "not-found" });

    const sigKey = opts.screenshotSigningKey;
    if (!sigKey) return reply.code(503).send({ error: "not-configured" });

    const { params, expiresAt } = signScreenshotUrl(id, position, sigKey);
    const url = `${publicUrl}/v1/staff/feedback/${id}/screenshots/${position}/data?${params}`;
    return { url, expiresAt };
  });

  app.get("/v1/staff/feedback/:id/screenshots/:position/data", { config: { skipAuth: true } }, async (req, reply) => {
    // Auth via signed URL query params (no bearer required)
    const { id, position: posStr } = req.params as { id: string; position: string };
    const position = Number(posStr);
    if (!isUuid(id) || !Number.isInteger(position)) return reply.code(403).send();

    const q = req.query as Record<string, string>;
    const { sig, exp } = q;
    const sigKey = opts.screenshotSigningKey;
    if (!sigKey || !sig || !exp || !verifyScreenshotSig(id, position, sig, exp, sigKey)) {
      return reply.code(403).send();
    }

    const { rows } = await db.query<{ type: string; data: Buffer }>(
      "select type, data from feedback_screenshots where feedback_id = $1 and position = $2",
      [id, position],
    );
    if (!rows.length) return reply.code(404).send();

    return reply
      .header("content-type", rows[0].type)
      .header("cache-control", "private, max-age=300")
      .header("content-disposition", "inline")
      .send(rows[0].data);
  });

  app.patch("/v1/staff/feedback/:id", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const { id } = req.params as { id: string };
    if (!isUuid(id)) return reply.code(404).send({ error: "not-found" });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const TRIAGE_STATUSES = new Set(["new", "triaged", "replied", "closed"]);
    if (body.status !== undefined && (typeof body.status !== "string" || !TRIAGE_STATUSES.has(body.status))) {
      return reply.code(400).send({ error: "invalid-status" });
    }

    const sets: string[] = [];
    const params: unknown[] = [id];
    if (body.status !== undefined) sets.push(`status = $${params.push(body.status)}`);
    if (body.assignee_id !== undefined) {
      if (body.assignee_id !== null && !isUuid(body.assignee_id)) return reply.code(400).send({ error: "invalid-assignee" });
      sets.push(`assignee_id = $${params.push(body.assignee_id)}`);
    }
    if (body.internal_notes !== undefined) {
      const notes = body.internal_notes === null ? null : String(body.internal_notes).slice(0, 10000);
      sets.push(`internal_notes = $${params.push(notes)}`);
    }
    if (body.contact_email !== undefined) {
      if (body.contact_email !== null && !isEmail(body.contact_email)) return reply.code(400).send({ error: "invalid-email" });
      sets.push(`contact_email = $${params.push(body.contact_email)}`);
    }

    if (sets.length) {
      // Ensure the triage row exists, then update it.
      await db.query(
        "insert into feedback_triage (feedback_id) values ($1) on conflict (feedback_id) do nothing",
        [id],
      );
      await db.query(
        `update feedback_triage set ${sets.join(", ")}, updated_at = now() where feedback_id = $1`,
        params,
      );
      await auditLog(db, caller.userId, "set_feedback_status", "feedback", id);
    }

    // Return empty 200; callers may follow with GET /:id for the full object.
    return reply.code(200).send({});
  });

  app.post("/v1/staff/feedback/:id/reply", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    // Rate limit: 10 per staff member per minute
    const { rows: rl } = await db.query<{ n: string }>(
      `select count(*)::text as n from staff_audit_log
       where actor_id = $1 and action = 'reply_feedback' and created_at > now() - interval '1 minute'`,
      [caller.userId],
    );
    if (Number(rl[0]?.n ?? 0) >= 10) return reply.code(429).send({ error: "rate-limited" });

    const { id } = req.params as { id: string };
    if (!isUuid(id)) return reply.code(404).send({ error: "not-found" });

    const { rows: fbRows } = await db.query("select 1 from feedback where id = $1", [id]);
    if (!fbRows.length) return reply.code(404).send({ error: "not-found" });

    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!isEmail(body.to)) return reply.code(400).send({ error: "invalid-email" });
    const msgBody = typeof body.body === "string" ? body.body.trim() : "";
    if (!msgBody) return reply.code(400).send({ error: "empty-body" });
    const subject = typeof body.subject === "string" ? body.subject.trim() : "Re: your feedback";

    // Goes out from the mailer's own address; answers reach hello@nekkoagent.com.
    if (!opts.mailer) return reply.code(503).send({ error: "email-not-configured" });
    const htmlBody = `<!doctype html><html><body style="margin:0;background:#fbf6f8;font-family:'Inter Tight',system-ui,sans-serif;color:#000">
<div style="max-width:520px;margin:0 auto;padding:32px 24px">
<p style="font-size:20px;font-weight:700;color:#5a2352;margin:0 0 24px">Nekko Agent</p>
${msgBody.split("\n").map((l) => `<p>${escape(l)}</p>`).join("\n")}
<p style="color:#52525e;font-size:12px;margin-top:32px">Nekko Labs LLC</p>
</div></body></html>`;
    try {
      await opts.mailer({ to: String(body.to), subject, text: msgBody, html: htmlBody, headers: {} });
    } catch (e) {
      req.log.error({ err: e }, "feedback reply email failed");
      return reply.code(502).send({ error: "email-failed" });
    }

    // Store reply metadata (no body stored - privacy)
    await db.query(
      `insert into feedback_replies (feedback_id, sent_to, sent_by, subject) values ($1, $2, $3, $4)`,
      [id, String(body.to), caller.userId, subject],
    );
    // Update triage status to 'replied'
    await db.query(
      `insert into feedback_triage (feedback_id, status, updated_at) values ($1, 'replied', now())
       on conflict (feedback_id) do update set status = 'replied', updated_at = now()`,
      [id],
    );
    await auditLog(db, caller.userId, "reply_feedback", "feedback", id);
    return reply.code(202).send({ sent: true });
  });

  // -------------------------------------------------------------------------
  // Outreach contacts
  // -------------------------------------------------------------------------

  const CONTACT_TYPES = new Set(["creator", "press", "partner", "customer"]);
  const CONTACT_STATUSES = new Set(["active", "paused", "done"]);

  app.get("/v1/staff/outreach/contacts", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const q = req.query as Record<string, string>;
    const limit = clamp(q.limit, 100, 50);
    const params: unknown[] = [limit + 1];
    const filters: string[] = [];
    if (q.type && CONTACT_TYPES.has(q.type)) { filters.push(`type = $${params.push(q.type)}`); }
    if (q.status && CONTACT_STATUSES.has(q.status)) { filters.push(`status = $${params.push(q.status)}`); }
    if (q.q) { filters.push(`(lower(name) like lower($${params.push("%" + q.q.slice(0, 100) + "%")}) or lower(email) like lower($${params.push(q.q.slice(0, 100) + "%")}))`); }
    if (q.cursor) {
      const at = readCursor(q.cursor);
      if (!at) return reply.code(400).send({ error: "bad-cursor" });
      filters.push(`(date_trunc('milliseconds', created_at), id) < ($${params.push(at.at)}::timestamptz, $${params.push(at.id)}::uuid)`);
    }
    const where = filters.length ? "where " + filters.join(" and ") : "";

    const { rows } = await db.query<{
      id: string; name: string; email: string; type: string; status: string;
      last_contact_at: string | null; next_step: string | null; created_at: string;
    }>(
      `select id, name, email, type, status, last_contact_at, next_step, created_at
       from outreach_contacts ${where} order by date_trunc('milliseconds', created_at) desc, id desc limit $1`,
      params,
    );

    const { rows: tot } = await db.query<{ n: string }>("select count(*)::text as n from outreach_contacts", []);
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];

    return {
      rows: page,
      nextCursor: hasMore && last ? cursorOf(last.created_at, last.id) : null,
      total: Number(tot[0]?.n ?? 0),
    };
  });

  app.post("/v1/staff/outreach/contacts", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 200) : "";
    if (!name) return reply.code(400).send({ error: "name-required" });
    if (!isEmail(body.email)) return reply.code(400).send({ error: "invalid-email" });
    if (!CONTACT_TYPES.has(String(body.type))) return reply.code(400).send({ error: "invalid-type" });
    const status = CONTACT_STATUSES.has(String(body.status)) ? String(body.status) : "active";

    try {
      const { rows } = await db.query<{
        id: string; name: string; email: string; type: string; status: string;
        last_contact_at: string | null; next_step: string | null; created_at: string;
      }>(
        `insert into outreach_contacts (name, email, type, status, notes, last_contact_at, next_step, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         returning id, name, email, type, status, last_contact_at, next_step, created_at`,
        [name, String(body.email), String(body.type), status,
          typeof body.notes === "string" ? body.notes.slice(0, 10000) : null,
          body.last_contact_at || null,
          typeof body.next_step === "string" ? body.next_step.slice(0, 500) : null,
          caller.userId],
      );
      return reply.code(201).send(rows[0]);
    } catch (e: unknown) {
      if ((e as { code?: string }).code === "23505") return reply.code(409).send({ error: "duplicate" });
      throw e;
    }
  });

  app.patch("/v1/staff/outreach/contacts/:id", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const { id } = req.params as { id: string };
    if (!isUuid(id)) return reply.code(404).send({ error: "not-found" });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const sets: string[] = ["updated_at = now()"];
    const params: unknown[] = [id];
    if (body.name !== undefined) sets.push(`name = $${params.push(String(body.name).trim().slice(0, 200))}`);
    if (body.email !== undefined) {
      if (!isEmail(body.email)) return reply.code(400).send({ error: "invalid-email" });
      sets.push(`email = $${params.push(body.email)}`);
    }
    if (body.type !== undefined) {
      if (!CONTACT_TYPES.has(String(body.type))) return reply.code(400).send({ error: "invalid-type" });
      sets.push(`type = $${params.push(body.type)}`);
    }
    if (body.status !== undefined) {
      if (!CONTACT_STATUSES.has(String(body.status))) return reply.code(400).send({ error: "invalid-status" });
      sets.push(`status = $${params.push(body.status)}`);
    }
    if (body.notes !== undefined) sets.push(`notes = $${params.push(body.notes === null ? null : String(body.notes).slice(0, 10000))}`);
    if (body.last_contact_at !== undefined) sets.push(`last_contact_at = $${params.push(body.last_contact_at || null)}`);
    if (body.next_step !== undefined) sets.push(`next_step = $${params.push(body.next_step === null ? null : String(body.next_step).slice(0, 500))}`);

    try {
      const { rows } = await db.query<{
        id: string; name: string; email: string; type: string; status: string;
        last_contact_at: string | null; next_step: string | null; created_at: string;
      }>(
        `update outreach_contacts set ${sets.join(", ")} where id = $1
         returning id, name, email, type, status, last_contact_at, next_step, created_at`,
        params,
      );
      if (!rows.length) return reply.code(404).send({ error: "not-found" });
      return rows[0];
    } catch (e: unknown) {
      if ((e as { code?: string }).code === "23505") return reply.code(409).send({ error: "duplicate" });
      throw e;
    }
  });

  app.delete("/v1/staff/outreach/contacts/:id", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const { id } = req.params as { id: string };
    if (!isUuid(id)) return reply.code(404).send({ error: "not-found" });

    const { rows } = await db.query("delete from outreach_contacts where id = $1 returning id", [id]);
    if (!rows.length) return reply.code(404).send({ error: "not-found" });
    return reply.code(204).send();
  });

  app.post("/v1/staff/outreach/contacts/import", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const csv = typeof body.file === "string" ? body.file : "";
    if (!csv) return reply.code(400).send({ error: "file-required" });
    if (csv.length > 1024 * 1024) return reply.code(400).send({ error: "file-too-large" });

    const lines = csv.split(/\r?\n/).filter((l) => l.trim());
    if (!lines.length) return reply.code(400).send({ error: "empty-file" });

    // Parse header row
    const headers = lines[0].split(",").map((h) => h.trim().toLowerCase().replace(/^"(.*)"$/, "$1"));
    const col = (name: string) => headers.indexOf(name);
    const getCell = (row: string[], i: number) => {
      if (i < 0 || i >= row.length) return "";
      const cell = row[i].trim().replace(/^"(.*)"$/, "$1");
      return cell;
    };

    let imported = 0;
    let skipped = 0;
    const errors: { row: number; reason: string }[] = [];

    for (let i = 1; i < lines.length; i++) {
      const cells = lines[i].split(",");
      const email = getCell(cells, col("email"));
      const name = getCell(cells, col("name")) || email;
      const type = getCell(cells, col("type")) || "partner";
      const status = getCell(cells, col("status")) || "active";

      if (!isEmail(email)) { errors.push({ row: i + 1, reason: "invalid email" }); continue; }
      if (!CONTACT_TYPES.has(type)) { errors.push({ row: i + 1, reason: `invalid type '${type}'` }); continue; }
      if (!CONTACT_STATUSES.has(status)) { errors.push({ row: i + 1, reason: `invalid status '${status}'` }); continue; }

      try {
        await db.query(
          `insert into outreach_contacts (name, email, type, status, created_by)
           values ($1, $2, $3, $4, $5)
           on conflict (lower(email), type) do nothing`,
          [name.slice(0, 200), email, type, status, caller.userId],
        );
        imported++;
      } catch {
        skipped++;
      }
    }

    return { imported, skipped, errors };
  });

  // -------------------------------------------------------------------------
  // Newsletters
  // -------------------------------------------------------------------------

  app.get("/v1/staff/newsletters", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const q = req.query as Record<string, string>;
    const limit = clamp(q.limit, 100, 50);
    const params: unknown[] = [limit + 1];
    const filters: string[] = [];
    if (q.status) filters.push(`ns.status = $${params.push(q.status)}`);
    if (q.cursor) {
      const at = readCursor(q.cursor);
      if (!at) return reply.code(400).send({ error: "bad-cursor" });
      filters.push(`(date_trunc('milliseconds', ns.created_at), ns.id) < ($${params.push(at.at)}::timestamptz, $${params.push(at.id)}::uuid)`);
    }
    const where = filters.length ? "where " + filters.join(" and ") : "";

    const { rows } = await db.query<{
      id: string; subject: string; status: string; total_count: number | null;
      sent_count: number; failed_count: number; created_by_email: string | null;
      created_at: string; finished_at: string | null;
    }>(
      `select ns.id, ns.subject, ns.status, ns.total_count, ns.sent_count, ns.failed_count,
              u.email as created_by_email, ns.created_at, ns.finished_at
       from newsletter_sends ns left join users u on u.id = ns.created_by
       ${where} order by date_trunc('milliseconds', ns.created_at) desc, ns.id desc limit $1`,
      params,
    );

    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];

    return {
      rows: page.map((r) => ({ ...r, created_by: r.created_by_email, created_by_email: undefined })),
      nextCursor: hasMore && last ? cursorOf(last.created_at, last.id) : null,
    };
  });

  app.post("/v1/staff/newsletters", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const subject = typeof body.subject === "string" ? body.subject.trim().slice(0, 500) : "";
    const bodyMd = typeof body.body_md === "string" ? body.body_md.slice(0, 100000) : "";
    if (!subject) return reply.code(400).send({ error: "subject-required" });
    if (!bodyMd) return reply.code(400).send({ error: "body-required" });

    const { rows } = await db.query<{ id: string; status: string; created_at: string }>(
      `insert into newsletter_sends (subject, body_md, created_by)
       values ($1, $2, $3) returning id, status, created_at`,
      [subject, bodyMd, caller.userId],
    );

    return reply.code(201).send({ id: rows[0].id, status: rows[0].status, subject, body_md: bodyMd, created_at: rows[0].created_at });
  });

  app.get("/v1/staff/newsletters/audience-count", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    // Count opted-in signups + users, deduped by lower(email), not suppressed
    const { rows } = await db.query<{ count: string }>(
      `select count(distinct lower(email))::text as count
       from (
         ${AUDIENCE_SQL}
       ) emails`,
      [],
    );

    return { count: Number(rows[0]?.count ?? 0) };
  });

  app.get("/v1/staff/newsletters/:id", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const { id } = req.params as { id: string };
    if (!isUuid(id)) return reply.code(404).send({ error: "not-found" });

    const { rows } = await db.query<{
      id: string; subject: string; body_md: string; status: string;
      scheduled_at: string | null; total_count: number | null; sent_count: number;
      failed_count: number; created_by_email: string | null; created_at: string;
      started_at: string | null; finished_at: string | null;
    }>(
      `select ns.id, ns.subject, ns.body_md, ns.status, ns.scheduled_at,
              ns.total_count, ns.sent_count, ns.failed_count,
              u.email as created_by_email, ns.created_at, ns.started_at, ns.finished_at
       from newsletter_sends ns left join users u on u.id = ns.created_by
       where ns.id = $1`,
      [id],
    );
    if (!rows.length) return reply.code(404).send({ error: "not-found" });

    const r = rows[0];
    return { ...r, created_by: r.created_by_email, created_by_email: undefined };
  });

  app.patch("/v1/staff/newsletters/:id", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const { id } = req.params as { id: string };
    if (!isUuid(id)) return reply.code(404).send({ error: "not-found" });

    const { rows: check } = await db.query<{ status: string }>("select status from newsletter_sends where id = $1", [id]);
    if (!check.length) return reply.code(404).send({ error: "not-found" });
    if (check[0].status !== "draft") return reply.code(409).send({ error: "not-draft" });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const sets: string[] = ["updated_at = now()"];
    const params: unknown[] = [id];
    if (body.subject !== undefined) sets.push(`subject = $${params.push(String(body.subject).trim().slice(0, 500))}`);
    if (body.body_md !== undefined) sets.push(`body_md = $${params.push(String(body.body_md).slice(0, 100000))}`);

    const { rows } = await db.query<{
      id: string; subject: string; body_md: string; status: string;
      scheduled_at: string | null; total_count: number | null; sent_count: number;
      failed_count: number; created_by_email: string | null; created_at: string;
      started_at: string | null; finished_at: string | null;
    }>(
      `update newsletter_sends set ${sets.join(", ")} where id = $1 and status = 'draft'
       returning id, subject, body_md, status, scheduled_at, total_count, sent_count, failed_count,
                 (select email from users where id = created_by) as created_by_email,
                 created_at, started_at, finished_at`,
      params,
    );

    // Sent or scheduled since the check above: what goes out is what was approved.
    if (!rows.length) return reply.code(409).send({ error: "not-draft" });
    const r = rows[0];
    return { ...r, created_by: r.created_by_email, created_by_email: undefined };
  });

  app.get("/v1/staff/newsletters/:id/preview", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const { id } = req.params as { id: string };
    if (!isUuid(id)) return reply.code(404).send({ error: "not-found" });

    const { rows } = await db.query<{ subject: string; body_md: string }>(
      "select subject, body_md from newsletter_sends where id = $1",
      [id],
    );
    if (!rows.length) return reply.code(404).send({ error: "not-found" });

    const unsubscribeUrl = `${publicUrl}/v1/newsletters/unsubscribe?token=PREVIEW`;
    const { html } = newsletterEmailBody(rows[0].subject, rows[0].body_md, unsubscribeUrl, postalAddress);

    return reply.type("text/html; charset=utf-8").header("cache-control", "no-store").send(html);
  });

  app.post("/v1/staff/newsletters/:id/test-send", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const { id } = req.params as { id: string };
    if (!isUuid(id)) return reply.code(404).send({ error: "not-found" });

    const { rows } = await db.query<{ subject: string; body_md: string; status: string }>(
      "select subject, body_md, status from newsletter_sends where id = $1",
      [id],
    );
    if (!rows.length) return reply.code(404).send({ error: "not-found" });
    if (rows[0].status !== "draft") return reply.code(409).send({ error: "not-draft" });

    const { rows: staffUser } = await db.query<{ email: string }>("select email from users where id = $1", [caller.userId]);
    const to = staffUser[0]?.email;
    if (!to) return reply.code(404).send({ error: "not-found" });

    const unsubscribeUrl = `${publicUrl}/v1/newsletters/unsubscribe?token=TEST`;
    const { html, text } = newsletterEmailBody(rows[0].subject, rows[0].body_md, unsubscribeUrl, postalAddress);

    if (!opts.mailer) return reply.code(503).send({ error: "email-not-configured" });
    try {
      await opts.mailer({ to, subject: `[Test] ${rows[0].subject}`, html, text, headers: {} });
    } catch (e) {
      req.log.error(e, "newsletter test send failed");
      return reply.code(502).send({ error: "email-failed" });
    }

    await auditLog(db, caller.userId, "newsletter_test_send", "newsletter", id);
    return reply.code(202).send({ sent: true, to });
  });

  app.post("/v1/staff/newsletters/:id/send", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });
    if (!(await isAdmin(db, caller.userId, adminEmailSet))) return reply.code(403).send({ error: "admin-required" });

    const { id } = req.params as { id: string };
    if (!isUuid(id)) return reply.code(404).send({ error: "not-found" });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const scheduledAt = typeof body.scheduledAt === "string" ? body.scheduledAt : null;
    if (scheduledAt !== null && Number.isNaN(Date.parse(scheduledAt))) return reply.code(400).send({ error: "invalid-scheduledAt" });

    const result = await db.transaction(async (tx) => {
      const { rows } = await tx.query<{ status: string }>(
        "select status from newsletter_sends where id = $1 for update",
        [id],
      );
      if (!rows.length) return { error: "not-found" as const, code: 404 };
      if (rows[0].status !== "draft") return { error: "not-draft" as const, code: 409 };

      // Check no other send is in progress by this staff member
      const { rows: inProgress } = await tx.query(
        `select 1 from newsletter_sends where created_by = $1 and status = 'sending'`,
        [caller.userId],
      );
      if (inProgress.length) return { error: "send-in-progress" as const, code: 409 };

      const newStatus = scheduledAt ? "scheduled" : "sending";

      // Snapshot the audience
      const { rows: audience } = await tx.query<{ email: string }>(
        `select distinct lower(email) as email
         from (
           ${AUDIENCE_SQL}
         ) emails`,
        [],
      );

      const totalCount = audience.length;

      // Insert send items with idempotency keys
      for (const row of audience) {
        const idKey = createHash("sha256").update(`${id}:${row.email}`).digest("hex");
        await tx.query(
          `insert into newsletter_send_items (send_id, email, idempotency_key) values ($1, $2, $3)
           on conflict (idempotency_key) do nothing`,
          [id, row.email, idKey],
        );
      }

      await tx.query(
        `update newsletter_sends set status = $2, scheduled_at = $3, total_count = $4,
                started_at = case when $2 = 'sending' then now() else null end, updated_at = now()
         where id = $1`,
        [id, newStatus, scheduledAt, totalCount],
      );

      return { status: newStatus, totalCount };
    });

    if ("error" in result) return reply.code(result.code ?? 500).send({ error: result.error });

    await auditLog(db, caller.userId, "newsletter_send", "newsletter", id, { scheduledAt });
    return reply.code(202).send({ id, status: result.status, total_count: result.totalCount });
  });

  app.delete("/v1/staff/newsletters/:id/send", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });
    if (!(await isAdmin(db, caller.userId, adminEmailSet))) return reply.code(403).send({ error: "admin-required" });

    const { id } = req.params as { id: string };
    if (!isUuid(id)) return reply.code(404).send({ error: "not-found" });

    const changed = await db.transaction(async (tx) => {
      const { rows } = await tx.query<{ status: string }>(
        "select status from newsletter_sends where id = $1 for update",
        [id],
      );
      if (!rows.length) return "not-found";
      if (rows[0].status === "sending") return "already-sending";
      if (rows[0].status !== "scheduled") return "not-scheduled";
      await tx.query("update newsletter_sends set status = 'draft', scheduled_at = null where id = $1", [id]);
      await tx.query("delete from newsletter_send_items where send_id = $1", [id]);
      return "ok";
    });

    if (changed === "not-found") return reply.code(404).send({ error: "not-found" });
    if (changed === "already-sending") return reply.code(409).send({ error: "already-sending" });
    if (changed === "not-scheduled") return reply.code(409).send({ error: "not-scheduled" });
    return reply.code(204).send();
  });

  // -------------------------------------------------------------------------
  // Newsletter unsubscribe (public, no auth)
  // -------------------------------------------------------------------------

  app.get("/v1/newsletters/unsubscribe", async (req, reply) => {
    const q = req.query as Record<string, string>;
    const token = q.token || "";
    if (!token || token === "PREVIEW" || token === "TEST") {
      return reply.type("text/html; charset=utf-8").send(`<!doctype html><html><body><p>This is a preview link.</p></body></html>`);
    }

    const { rows } = await db.query<{ email_hash: string; used_at: string | null }>(
      "select email_hash, used_at from newsletter_unsubscribe_tokens where token = $1",
      [token],
    );
    if (!rows.length) return reply.code(404).type("text/html; charset=utf-8").send(`<!doctype html><html><body><p>Link not found.</p></body></html>`);

    const html = `<!doctype html><html><head><meta charset="utf-8"></head><body style="font-family:sans-serif;max-width:460px;margin:40px auto;padding:20px">
<h1>Unsubscribe from Nekko Agent</h1>
<p>Click the button to unsubscribe from newsletter emails.</p>
<form method="post" action="/v1/newsletters/unsubscribe?token=${encodeURIComponent(token)}">
<button type="submit" style="padding:10px 20px;background:#5a2352;color:#fff;border:none;border-radius:6px;cursor:pointer">Unsubscribe</button>
</form></body></html>`;
    return reply.type("text/html; charset=utf-8").header("cache-control", "no-store").send(html);
  });

  app.post("/v1/newsletters/unsubscribe", async (req, reply) => {
    const q = req.query as Record<string, string>;
    const token = q.token || "";
    if (!token) return reply.code(404).send();

    const { rows } = await db.query<{ email_hash: string; used_at: string | null }>(
      "select email_hash, used_at from newsletter_unsubscribe_tokens where token = $1",
      [token],
    );
    if (!rows.length) return reply.code(404).type("text/html; charset=utf-8").send(`<!doctype html><html><body><p>Link not found.</p></body></html>`);

    if (!rows[0].used_at) {
      // Withdraw consent across all sources without removing an account or waitlist place.
      await db.transaction(async (tx) => {
        await tx.query(
          `with off as (
             update users set marketing_consent = false
             where ${hashSql("email")} = $1 and marketing_consent returning id
           )
           insert into consent_history (user_id, kind, value) select id, 'marketing', false from off`,
          [rows[0].email_hash],
        );
        await tx.query(`update signups set marketing_opt_in = false, updated_at = now() where ${hashSql("email")} = $1 and marketing_opt_in`, [rows[0].email_hash]);
        await tx.query(`update library_guests set product_updates_at = null, consent_version = null where ${hashSql("email")} = $1`, [rows[0].email_hash]);
        await tx.query("update newsletter_unsubscribe_tokens set used_at = now() where token = $1", [token]);
      });
    }

    return reply.type("text/html; charset=utf-8").send(`<!doctype html><html><head><meta charset="utf-8"></head><body style="font-family:sans-serif;max-width:460px;margin:40px auto;padding:20px">
<h1>Unsubscribed</h1><p>You won't receive newsletter emails from Nekko Agent. <a href="https://nekkoagent.com">nekkoagent.com</a></p>
</body></html>`);
  });

  // -------------------------------------------------------------------------
  // Push subscriptions
  // -------------------------------------------------------------------------

  app.get("/v1/staff/push/vapid-public-key", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    if (!opts.vapid) return reply.code(503).send({ error: "not-configured" });
    return { publicKey: opts.vapid.publicKey };
  });

  app.post("/v1/staff/push/subscriptions", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const endpoint = typeof body.endpoint === "string" ? body.endpoint : "";
    const keys = (body.keys ?? {}) as Record<string, unknown>;
    const p256dh = typeof keys.p256dh === "string" ? keys.p256dh : "";
    const authKey = typeof keys.auth === "string" ? keys.auth : "";

    if (!endpoint || !p256dh || !authKey) return reply.code(400).send({ error: "invalid-subscription" });

    // Upsert: same endpoint updates keys
    const { rows } = await db.query<{ id: string }>(
      `insert into staff_push_subscriptions (user_id, endpoint, p256dh, auth_key)
       values ($1, $2, $3, $4)
       on conflict (endpoint) do update set p256dh = excluded.p256dh, auth_key = excluded.auth_key, user_id = excluded.user_id
       returning id`,
      [caller.userId, endpoint, p256dh, authKey],
    );

    await auditLog(db, caller.userId, "push_subscribe");
    return reply.code(201).send({ id: rows[0].id });
  });

  app.delete("/v1/staff/push/subscriptions", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const endpoint = typeof body.endpoint === "string" ? body.endpoint : "";
    if (!endpoint) return reply.code(400).send({ error: "endpoint-required" });

    await db.query("delete from staff_push_subscriptions where endpoint = $1 and user_id = $2", [endpoint, caller.userId]);
    await auditLog(db, caller.userId, "push_unsubscribe");
    return reply.code(204).send();
  });

  // -------------------------------------------------------------------------
  // Notification preferences
  // -------------------------------------------------------------------------

  const DEFAULT_EVENTS = { waitlist_signup: true, account_created: true, feedback_received: true, privacy_case_filed: true, newsletter_finished: true };

  app.get("/v1/staff/notifications/prefs", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const { rows } = await db.query<{ events: Record<string, boolean>; email_digest: boolean }>(
      `select coalesce(p.events, d.events) as events, coalesce(p.email_digest, d.email_digest) as email_digest
       from staff_notification_defaults d
       left join staff_notification_prefs p on p.user_id = $1`,
      [caller.userId],
    );

    const r = rows[0] ?? { events: DEFAULT_EVENTS, email_digest: true };
    return { events: r.events, emailDigest: r.email_digest };
  });

  app.put("/v1/staff/notifications/prefs", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const events = body.events && typeof body.events === "object" ? body.events as Record<string, boolean> : DEFAULT_EVENTS;
    const emailDigest = body.emailDigest !== undefined ? !!body.emailDigest : true;

    await db.query(
      `insert into staff_notification_prefs (user_id, events, email_digest)
       values ($1, $2::jsonb, $3)
       on conflict (user_id) do update set events = excluded.events, email_digest = excluded.email_digest, updated_at = now()`,
      [caller.userId, JSON.stringify(events), emailDigest],
    );
    await auditLog(db, caller.userId, "setting_change");
    return { events, emailDigest };
  });

  app.get("/v1/staff/notifications/defaults", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });
    if (!(await isAdmin(db, caller.userId, adminEmailSet))) return reply.code(403).send({ error: "admin-required" });

    const { rows } = await db.query<{ events: Record<string, boolean>; email_digest: boolean }>(
      "select events, email_digest from staff_notification_defaults where id = 1",
      [],
    );
    const r = rows[0] ?? { events: DEFAULT_EVENTS, email_digest: true };
    return { events: r.events, emailDigest: r.email_digest };
  });

  app.put("/v1/staff/notifications/defaults", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });
    if (!(await isAdmin(db, caller.userId, adminEmailSet))) return reply.code(403).send({ error: "admin-required" });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const events = body.events && typeof body.events === "object" ? body.events as Record<string, boolean> : DEFAULT_EVENTS;
    const emailDigest = body.emailDigest !== undefined ? !!body.emailDigest : true;

    await db.query(
      `update staff_notification_defaults set events = $1::jsonb, email_digest = $2, updated_at = now() where id = 1`,
      [JSON.stringify(events), emailDigest],
    );
    await auditLog(db, caller.userId, "setting_change");
    return { events, emailDigest };
  });

  // -------------------------------------------------------------------------
  // Staff members
  // -------------------------------------------------------------------------

  app.get("/v1/staff/members", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });
    if (!(await isAdmin(db, caller.userId, adminEmailSet))) return reply.code(403).send({ error: "admin-required" });

    const { rows } = await db.query<{ id: string; email: string; role: string; created_at: string }>(
      `select u.id, u.email, sm.role, sm.created_at
       from staff_members sm join users u on u.id = sm.user_id
       order by sm.created_at, sm.user_id`,
      [],
    );
    return { members: rows };
  });

  app.patch("/v1/staff/members/:id", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });
    if (!(await isAdmin(db, caller.userId, adminEmailSet))) return reply.code(403).send({ error: "admin-required" });

    const { id } = req.params as { id: string };
    if (!isUuid(id)) return reply.code(404).send({ error: "not-found" });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const role = body.role;
    if (role !== "staff" && role !== "admin") return reply.code(400).send({ error: "invalid-role" });

    if (id === caller.userId && role !== "admin") return reply.code(409).send({ error: "cannot-demote-self" });

    const { rows } = await db.query<{ user_id: string; role: string }>(
      `update staff_members set role = $1, updated_at = now() where user_id = $2 returning user_id as id, role`,
      [role, id],
    );
    if (!rows.length) return reply.code(404).send({ error: "not-found" });
    return rows[0];
  });

  // -------------------------------------------------------------------------
  // Audit log
  // -------------------------------------------------------------------------

  app.get("/v1/staff/audit", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!(await isStaff(db, caller.userId))) return reply.code(404).send({ error: "not-found" });

    const q = req.query as Record<string, string>;
    const limit = clamp(q.limit, 100, 50);
    const params: unknown[] = [limit + 1];
    const filters: string[] = [];
    if (q.actor && isUuid(q.actor)) filters.push(`sal.actor_id = $${params.push(q.actor)}`);
    if (q.action) filters.push(`sal.action = $${params.push(q.action)}`);
    if (q.targetKind) filters.push(`sal.target_kind = $${params.push(q.targetKind)}`);
    if (q.since && Number.isNaN(Date.parse(q.since))) return reply.code(400).send({ error: "bad-since" });
    if (q.cursor && !/^\d{1,18}$/.test(q.cursor)) return reply.code(400).send({ error: "bad-cursor" });
    if (q.since) filters.push(`sal.created_at >= $${params.push(new Date(q.since).toISOString())}::timestamptz`);
    if (q.cursor) filters.push(`sal.id < $${params.push(q.cursor)}::bigint`);
    const where = filters.length ? "where " + filters.join(" and ") : "";

    const { rows } = await db.query<{
      id: string; actor_email: string; action: string; target_kind: string | null;
      target_id: string | null; detail: Record<string, unknown>; created_at: string;
    }>(
      `select sal.id::text, u.email as actor_email, sal.action, sal.target_kind, sal.target_id, sal.detail, sal.created_at
       from staff_audit_log sal join users u on u.id = sal.actor_id
       ${where} order by sal.id desc limit $1`,
      params,
    );

    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];

    await auditLog(db, caller.userId, "view_audit_log");

    return {
      rows: page,
      nextCursor: hasMore && last ? last.id : null,
    };
  });
}

// ---------------------------------------------------------------------------
// Newsletter worker (runs in index.ts on a 15-second interval)
// ---------------------------------------------------------------------------

/** Databases with a batch running: a slow batch outlasts the 15-second timer, and the next tick would mail the same people again. */
const running = new WeakSet<Db>();

/**
 * Sends one batch of pending newsletter send items, starting scheduled
 * newsletters whose time has come. Returns the count sent. When the trouble is
 * Resend or our account rather than one address, the batch stops, the rest stay
 * pending for the next tick, and it throws so the alert goes out.
 */
export async function processNewsletterBatch(...args: Parameters<typeof runNewsletterBatch>): Promise<number> {
  const [db] = args;
  if (running.has(db)) return 0;
  running.add(db);
  try {
    return await runNewsletterBatch(...args);
  } finally {
    running.delete(db);
  }
}

async function runNewsletterBatch(
  db: Db,
  mailer: Mailer | undefined,
  publicUrl: string,
  postalAddress: string,
  pushDispatch?: (event: import("./push.js").PushEvent) => void,
): Promise<number> {
  if (!mailer) return 0;

  await db.query(
    "update newsletter_sends set status = 'sending', started_at = now(), updated_at = now() where status = 'scheduled' and scheduled_at <= now()",
    [],
  );

  // Pick up to 50 pending items for 'sending' newsletters (not scheduled)
  const { rows: items } = await db.query<{
    item_id: string; send_id: string; email: string; idempotency_key: string;
    subject: string; body_md: string;
  }>(
    `select si.id as item_id, si.send_id, si.email, si.idempotency_key,
            ns.subject, ns.body_md
     from newsletter_send_items si
     join newsletter_sends ns on ns.id = si.send_id
     where si.status = 'pending' and ns.status = 'sending'
     order by si.id limit 50`,
    [],
  );

  let sent = 0;
  let stopped: unknown;

  for (const item of items) {
    // The audience was snapshotted when the send was made: someone who has opted out since is skipped.
    const { rows: agreed } = await db.query(`select 1 from (${AUDIENCE_SQL}) a where lower(a.email) = lower($1) limit 1`, [item.email]);
    if (!agreed.length) {
      await db.query("update newsletter_send_items set status = 'skipped' where id = $1", [item.item_id]);
      continue;
    }

    const unsubUrl = await updatesUnsubscribeUrl(db, item.email, publicUrl);
    const { html, text } = newsletterEmailBody(item.subject, item.body_md, unsubUrl, postalAddress);

    try {
      await mailer({
        to: item.email,
        subject: item.subject,
        html,
        text,
        headers: unsubscribeHeaders(unsubUrl),
        idempotencyKey: item.idempotency_key,
      });
      await db.query(
        "update newsletter_send_items set status = 'sent', sent_at = now() where id = $1",
        [item.item_id],
      );
      sent++;
    } catch (e) {
      if (isRetryable(e)) {
        stopped = e;
        break;
      }
      await db.query(
        "update newsletter_send_items set status = 'failed', failed_at = now(), error = $2 where id = $1",
        [item.item_id, (e instanceof Error ? e.message : String(e)).slice(0, 500)],
      );
    }
  }

  // Update counts for every send under way, including one with nobody to go to or whose last batch was cut off by a restart.
  const { rows: active } = await db.query<{ id: string }>("select id from newsletter_sends where status = 'sending'", []);
  for (const { id: sendId } of active) {
    const { rows: counts } = await db.query<{ sent_count: string; failed_count: string; pending_count: string }>(
      `select
         count(*) filter (where status = 'sent')::text as sent_count,
         count(*) filter (where status = 'failed')::text as failed_count,
         count(*) filter (where status = 'pending')::text as pending_count
       from newsletter_send_items where send_id = $1`,
      [sendId],
    );
    const { sent_count, failed_count, pending_count } = counts[0] ?? { sent_count: "0", failed_count: "0", pending_count: "0" };

    await db.query(
      "update newsletter_sends set sent_count = $2, failed_count = $3, updated_at = now() where id = $1",
      [sendId, Number(sent_count), Number(failed_count)],
    );

    // If no pending items remain, mark as 'sent' and fire push event
    if (Number(pending_count) === 0) {
      await db.query(
        "update newsletter_sends set status = 'sent', finished_at = now() where id = $1 and status = 'sending'",
        [sendId],
      );
      if (pushDispatch) {
        pushDispatch({ kind: "newsletter_finished", sendId, count: Number(sent_count) });
      }
    }
  }

  if (stopped) throw stopped;
  return sent;
}

// ---------------------------------------------------------------------------
// Helpers for invite email
// ---------------------------------------------------------------------------

function sendInviteEmail(mailer: Mailer, to: string, publicUrl: string): Promise<void> {
  const base = publicUrl.replace(/\/$/, "");
  const subject = "You're invited to try Nekko Agent";
  const signInUrl = `${base.replace("nekko-agent-api.fly.dev", "nekkoagent.com")}/account?signin=1`;
  const html = `<!doctype html><html><body style="margin:0;background:#fbf6f8;font-family:'Inter Tight',system-ui,-apple-system,'Segoe UI',sans-serif;color:#000">
<div style="max-width:520px;margin:0 auto;padding:32px 24px">
<p style="font-size:20px;font-weight:700;color:#5a2352;margin:0 0 24px">Nekko Agent</p>
<p>Hi,</p>
<p>You've been invited to join the Nekko Agent beta. Create your account to get started:</p>
<p style="margin:28px 0"><a href="${escape(signInUrl)}" style="background:linear-gradient(115deg,#190019,#3a1438);color:#fff;text-decoration:none;font-weight:600;padding:12px 22px;border-radius:999px;display:inline-block">Create my account</a></p>
<p style="color:#52525e;font-size:14px">Nekko Agent is a local AI assistant that runs on your Mac. No subscription required during beta.</p>
<p style="color:#52525e;font-size:12px;margin-top:32px">Nekko Labs LLC &middot; <a href="mailto:hello@nekkoagent.com" style="color:#52525e">hello@nekkoagent.com</a></p>
</div></body></html>`;
  const text = `Hi,\n\nYou've been invited to join the Nekko Agent beta.\n\nCreate your account: ${signInUrl}\n\nNekko Labs LLC`;
  return mailer({ to, subject, html, text, headers: {} });
}

/** Exported for use in feedback.ts and privacy-cases.ts. */
export { mdToHtml, newsletterEmailBody };
