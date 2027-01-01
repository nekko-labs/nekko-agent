import type { Db } from "./db.js";

export interface SignupInput {
  email: string;
  name: string | null;
  list: string;
  source: string | null;
  utm: Record<string, string>;
  /** Also send product updates; beta mail never depends on it. */
  marketing: boolean;
  /** The privacy policy version the form showed. */
  policyVersion: string | null;
  /**
   * True while the account gate is active (waitlist mode), so the team can
   * offer an early-access offer at launch. Set by the caller when recording a
   * 'cloud' list signup in waitlist mode; never set by the form.
   */
  earlyAccess?: boolean;
}

export type Parsed = { ok: true; value: SignupInput } | { ok: false; error: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/**
 * The lists a signup may join: the website's beta form, the app's setup
 * wizard, and the Nekko Cloud waitlist. Fixed on purpose: each (list, address)
 * pair is its own row with its own daily confirmation email, so letting callers
 * name a list would let a script send one address any number of emails a day.
 * A new waitlist is added here.
 */
export const LISTS: ReadonlySet<string> = new Set(["beta", "app", "cloud"]);

/**
 * Sources accepted for the 'cloud' waitlist. A short allowlist so only
 * recognised surfaces can be identified at launch. The website and app surfaces
 * pass one of these; anything else is stored as null.
 */
export const CLOUD_SOURCES: ReadonlySet<string> = new Set([
  "website", "pricing", "account", "app-desktop", "app-web", "ios", "android", "go-link",
]);

const POLICY_VERSION = /^[A-Za-z0-9._-]{1,32}$/;
const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const;

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  return trimmed ? trimmed.slice(0, max) : null;
}

/** Validates a form body. Unknown fields are ignored, never stored. */
export function parseSignup(body: unknown): Parsed {
  if (!body || typeof body !== "object") return { ok: false, error: "Expected a JSON body." };
  const b = body as Record<string, unknown>;
  const email = typeof b.email === "string" ? b.email.trim() : "";
  if (email.length > 320 || !EMAIL.test(email)) return { ok: false, error: "Enter a valid email address." };
  const list = b.list === undefined ? "beta" : b.list;
  if (typeof list !== "string" || !LISTS.has(list)) return { ok: false, error: "Unknown list." };
  // Source validation differs by list:
  // - beta/app: a path only (a full URL could carry query strings into the table).
  // - cloud: one of the recognised surface names from CLOUD_SOURCES.
  let source: string | null;
  if (list === "cloud") {
    const rawSource = text(b.source, 50);
    source = rawSource && CLOUD_SOURCES.has(rawSource) ? rawSource : null;
  } else {
    const rawSource = text(b.source, 200);
    source = rawSource && rawSource.startsWith("/") ? rawSource.split(/[?#]/)[0] : null;
  }
  const utm: Record<string, string> = {};
  const rawUtm = b.utm && typeof b.utm === "object" ? (b.utm as Record<string, unknown>) : {};
  for (const key of UTM_KEYS) {
    const v = text(rawUtm[key], 100);
    if (v) utm[key] = v;
  }
  if (b.marketing !== undefined && typeof b.marketing !== "boolean") return { ok: false, error: "marketing must be true or false." };
  if (b.policyVersion !== undefined && (typeof b.policyVersion !== "string" || !POLICY_VERSION.test(b.policyVersion))) {
    return { ok: false, error: "Unknown policy version." };
  }
  const policyVersion = (b.policyVersion as string | undefined) ?? null;
  return { ok: true, value: { email, name: text(b.name, 200), list, source, utm, marketing: b.marketing === true, policyVersion } };
}

/**
 * Records a signup. Signing up twice is not an error: the existing row keeps its
 * status and first-seen source, and picks up a name if it had none. An
 * unsubscribed address that signs up again goes back to pending. Marketing
 * consent and the policy version follow the latest signup: each one is a new
 * statement of what the person agreed to. If earlyAccess is true the row is
 * tagged for the early-access offer at launch; existing rows keep their tag.
 */
export async function recordSignup(db: Db, input: SignupInput): Promise<{ id: string; created: boolean }> {
  const { rows } = await db.query<{ id: string; created: boolean }>(
    `insert into signups (email, name, list, source, utm, marketing_opt_in, policy_version, early_access)
     values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
     on conflict (list, lower(email)) do update set
       name = coalesce(signups.name, excluded.name),
       status = case when signups.status = 'unsubscribed' then 'pending' else signups.status end,
       consented_at = now(),
       marketing_opt_in = excluded.marketing_opt_in,
       policy_version = excluded.policy_version,
       early_access = signups.early_access or excluded.early_access,
       updated_at = now()
     returning id, (xmax = 0) as created`,
    [input.email, input.name, input.list, input.source, JSON.stringify(input.utm), input.marketing, input.policyVersion, input.earlyAccess ?? false],
  );
  return rows[0];
}

/**
 * Confirms a Nekko Cloud waitlist signup without another email when the same
 * address already proved itself on another list, so a beta tester confirms
 * once. Agreeing to product news is new consent, and anyone can type any
 * address, so a signup that asks for news still gets the email unless the
 * address already agreed. Returns whether it confirmed the row.
 */
export async function confirmIfKnown(db: Db, signupId: string): Promise<boolean> {
  const { rows } = await db.query<{ id: string }>(
    `update signups s set status = 'confirmed', confirmed_at = now(), updated_at = now(),
       confirm_token_hash = null, confirm_expires_at = null
     where s.id = $1 and s.list = 'cloud' and s.status = 'pending'
       and exists (
         select 1 from signups k
         where k.id <> s.id and lower(k.email) = lower(s.email) and k.status in ('confirmed', 'invited', 'joined')
           and (not s.marketing_opt_in or k.marketing_opt_in))
     returning s.id`,
    [signupId],
  );
  return rows.length > 0;
}
