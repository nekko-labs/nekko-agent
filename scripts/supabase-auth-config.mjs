#!/usr/bin/env node
// Applies Nekko Cloud's sign-in setup to the Supabase project through the
// Management API (PATCH /v1/projects/{ref}/config/auth): Google, GitHub and
// Apple sign-in, custom SMTP through Resend, the sign-in email templates, and
// the site and redirect URLs. Runbook: docs/runbooks/cloud-sign-in-providers.md.
//
// Run it with the secrets injected, never exported or written to a file:
//   hypergate run --agent <agent> -- node scripts/supabase-auth-config.mjs            (dry run, the default)
//   hypergate run --agent <agent> -- node scripts/supabase-auth-config.mjs --apply
//
// A dry run reads the project's current auth config and prints what would
// change. Secrets are never printed, only "set" or "will be set". A provider
// whose variables are not all present is left alone, so the script can be run
// again as each provider's keys arrive.
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const API = 'https://api.supabase.com';

export const SITE_URL = 'https://app.nekkoagent.com/account';
/** Where a browser sign-in may come back to: the phones' scheme, and the engine's loopback listener (desktop and Local Web UI; the port is random). */
export const REDIRECT_URLS = ['nekko-agent://cloud-callback', 'http://127.0.0.1:*/callback', 'https://nekkoagent.com/account', 'https://app.nekkoagent.com/account'];
export const SMTP_DEFAULTS = { host: 'smtp.resend.com', port: '465', user: 'resend', adminEmail: 'no-reply@mail.nekkoagent.com', senderName: 'Nekko Agent' };
/** Apple's client secret is a JWT; Apple allows at most 6 months. */
const APPLE_SECRET_DAYS = 180;

/** Config keys whose values are never printed. */
export const isSecretKey = (key) => /secret|pass|private/i.test(key);

export function readTemplate(name) {
  return readFileSync(join(HERE, 'supabase-auth-templates', name), 'utf8');
}

/** The project ref: --project-ref, SUPABASE_PROJECT_REF, or the first label of SUPABASE_URL. */
export function projectRef(env, flag) {
  const ref = flag || env.SUPABASE_PROJECT_REF || (env.SUPABASE_URL ? new URL(env.SUPABASE_URL).hostname.split('.')[0] : '');
  if (!/^[a-z0-9]{10,30}$/.test(ref)) throw new Error('Give the project ref with --project-ref, SUPABASE_PROJECT_REF or SUPABASE_URL (https://<ref>.supabase.co).');
  return ref;
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');

/** Sign in with Apple's client secret: an ES256 JWT signed with the key downloaded from Apple. */
export function appleClientSecret({ teamId, keyId, servicesId, privateKey, now = Date.now() }) {
  const iat = Math.floor(now / 1000);
  const head = b64url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }));
  const body = b64url(JSON.stringify({ iss: teamId, iat, exp: iat + APPLE_SECRET_DAYS * 86400, aud: 'https://appleid.apple.com', sub: servicesId }));
  const key = createPrivateKey(privateKey.replace(/\\n/g, '\n'));
  const sig = sign('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' });
  return `${head}.${body}.${b64url(sig)}`;
}

const SECTIONS = ['urls', 'google', 'github', 'apple', 'smtp', 'templates'];

/**
 * What the auth config should be. Returns `{ config, skipped }`: `config` holds
 * only the keys this script owns for the sections that have all their inputs,
 * `skipped` says why each other section was left alone.
 */
export function desiredConfig(env, { current = {}, only = SECTIONS, now = Date.now(), templates = { confirmation: readTemplate('confirmation.html'), magicLink: readTemplate('magic-link.html') } } = {}) {
  const config = {};
  const skipped = [];
  const want = (s) => only.includes(s);
  const need = (section, names) => {
    const missing = names.filter((n) => !env[n]);
    if (missing.length) { skipped.push(`${section}: not set (${missing.join(', ')})`); return false; }
    return true;
  };

  if (want('urls')) {
    config.site_url = env.NEKKO_SITE_URL || SITE_URL;
    // Keep what the project already allows; only add ours.
    const have = String(current.uri_allow_list ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    config.uri_allow_list = [...new Set([...have, ...REDIRECT_URLS])].join(',');
  }
  if (want('google') && need('google', ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'])) {
    Object.assign(config, { external_google_enabled: true, external_google_client_id: env.GOOGLE_CLIENT_ID, external_google_secret: env.GOOGLE_CLIENT_SECRET });
  }
  if (want('github') && need('github', ['GITHUB_OAUTH_CLIENT_ID', 'GITHUB_OAUTH_CLIENT_SECRET'])) {
    Object.assign(config, { external_github_enabled: true, external_github_client_id: env.GITHUB_OAUTH_CLIENT_ID, external_github_secret: env.GITHUB_OAUTH_CLIENT_SECRET });
  }
  if (want('apple') && need('apple', ['APPLE_SERVICES_ID', 'APPLE_TEAM_ID', 'APPLE_KEY_ID', 'APPLE_PRIVATE_KEY'])) {
    Object.assign(config, {
      external_apple_enabled: true,
      // The Services ID, then the app's bundle id (what native iOS sign-in would send, harmless for the browser flow).
      external_apple_client_id: [env.APPLE_SERVICES_ID, env.APPLE_BUNDLE_ID || 'dev.nekkolabs.nekkoagent'].join(','),
      external_apple_secret: appleClientSecret({ teamId: env.APPLE_TEAM_ID, keyId: env.APPLE_KEY_ID, servicesId: env.APPLE_SERVICES_ID, privateKey: env.APPLE_PRIVATE_KEY, now }),
    });
  }
  if (want('smtp') && need('smtp', ['RESEND_SMTP_API_KEY'])) {
    Object.assign(config, {
      smtp_host: SMTP_DEFAULTS.host,
      smtp_port: SMTP_DEFAULTS.port,
      smtp_user: SMTP_DEFAULTS.user,
      smtp_pass: env.RESEND_SMTP_API_KEY,
      smtp_admin_email: env.SMTP_ADMIN_EMAIL || SMTP_DEFAULTS.adminEmail,
      smtp_sender_name: SMTP_DEFAULTS.senderName,
    });
  }
  if (want('templates')) {
    Object.assign(config, {
      // The apps ask for a 6 digit code that lasts 10 minutes. Keep EMAIL_CODE_LENGTH (apps/nekko-agent-api) the same.
      mailer_otp_length: 6,
      mailer_otp_exp: 600,
      // A first sign-in sends the Confirm signup email, a later one the Magic Link email.
      mailer_subjects_confirmation: 'Your Nekko Agent sign-in code',
      mailer_templates_confirmation_content: templates.confirmation,
      mailer_subjects_magic_link: 'Your Nekko Agent sign-in code',
      mailer_templates_magic_link_content: templates.magicLink,
    });
  }
  return { config, skipped };
}

const show = (v) => (typeof v === 'string' && v.length > 60 ? `${v.slice(0, 57)}...` : JSON.stringify(v));

/** One line per key that differs. Secrets and long bodies are described, never printed. */
export function diffConfig(current, desired) {
  const rows = [];
  for (const [key, want] of Object.entries(desired)) {
    const have = current[key];
    if (isSecretKey(key)) {
      // The API does not give secrets back, so a desired secret is always sent.
      rows.push({ key, change: 'secret', line: `~ ${key}: ${have ? 'set' : 'not set'} -> will be set (value hidden)` });
    } else if (typeof want === 'string' && want.length > 120) {
      if (have !== want) rows.push({ key, change: 'update', line: `~ ${key}: ${have ? `${String(have).length} chars` : 'empty'} -> ${want.length} chars` });
    } else if (have !== want) {
      rows.push({ key, change: have === undefined || have === null || have === '' ? 'add' : 'update', line: `${have === undefined || have === null || have === '' ? '+' : '~'} ${key}: ${show(have ?? null)} -> ${show(want)}` });
    }
  }
  return rows;
}

/** Replace every secret value in a text with a marker, so an error body can never leak one. */
export function scrub(text, secrets) {
  let out = String(text);
  for (const s of secrets) if (s && s.length >= 6) out = out.split(s).join('[hidden]');
  return out;
}

async function call(fetchImpl, token, method, ref, body, secrets) {
  const res = await fetchImpl(`${API}/v1/projects/${ref}/config/auth`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Supabase Management API answered ${res.status}: ${scrub(text, secrets).slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

export function parseArgs(argv) {
  const o = { apply: false, only: SECTIONS, projectRef: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') o.apply = true;
    else if (a === '--dry-run') o.apply = false;
    else if (a === '--project-ref') o.projectRef = argv[++i] ?? '';
    else if (a === '--only') {
      o.only = (argv[++i] ?? '').split(',').filter(Boolean);
      const bad = o.only.filter((s) => !SECTIONS.includes(s));
      if (!o.only.length || bad.length) throw new Error(`--only takes some of: ${SECTIONS.join(', ')}`);
    } else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`Unknown option ${a}`);
  }
  return o;
}

export async function run(argv, env, { fetchImpl = fetch, log = console.log, now = Date.now() } = {}) {
  const opts = parseArgs(argv);
  if (opts.help) {
    log(`Usage: hypergate run --agent <agent> -- node scripts/supabase-auth-config.mjs [--apply] [--only ${SECTIONS.join(',')}] [--project-ref <ref>]\nDry run by default. See docs/runbooks/cloud-sign-in-providers.md.`);
    return 0;
  }
  if (!env.SUPABASE_ACCESS_TOKEN) throw new Error('SUPABASE_ACCESS_TOKEN is not set. Run this through `hypergate run` with the supabase credential.');
  const ref = projectRef(env, opts.projectRef);
  const secrets = [env.SUPABASE_ACCESS_TOKEN, env.GOOGLE_CLIENT_SECRET, env.GITHUB_OAUTH_CLIENT_SECRET, env.RESEND_SMTP_API_KEY, env.APPLE_PRIVATE_KEY];
  const current = await call(fetchImpl, env.SUPABASE_ACCESS_TOKEN, 'GET', ref, undefined, secrets);
  const { config, skipped } = desiredConfig(env, { current, only: opts.only, now });
  const rows = diffConfig(current, config);
  log(`${opts.apply ? 'Applying to' : 'Dry run for'} Supabase project ${ref}`);
  for (const s of skipped) log(`  skipped, ${s}`);
  if (!rows.length) { log('Nothing to change.'); return 0; }
  for (const r of rows) log(`  ${r.line}`);
  if (!opts.apply) { log(`\n${rows.length} change(s) not applied. Run again with --apply to send them.`); return 0; }
  const body = Object.fromEntries(rows.map((r) => [r.key, config[r.key]]));
  await call(fetchImpl, env.SUPABASE_ACCESS_TOKEN, 'PATCH', ref, body, secrets);
  log(`\nApplied ${rows.length} change(s).`);
  if (config.external_apple_secret) log(`Apple's client secret expires in ${APPLE_SECRET_DAYS} days: run this again before then.`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  run(process.argv.slice(2), process.env).then((code) => process.exit(code), (e) => { console.error(e.message); process.exit(1); });
}
