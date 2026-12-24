import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generateKeyPairSync, createPublicKey, verify } from 'node:crypto';
import { appleClientSecret, desiredConfig, diffConfig, parseArgs, projectRef, run, scrub } from './supabase-auth-config.mjs';

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const templates = { confirmation: '<p>{{ .Token }}</p>', magicLink: '<p>{{ .Token }}</p>' };
const ENV = {
  SUPABASE_ACCESS_TOKEN: 'sbp_supersecrettoken',
  SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
  GOOGLE_CLIENT_ID: 'gid.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'GOCSPX-supersecretvalue',
  GITHUB_OAUTH_CLIENT_ID: 'Iv1.abc',
  GITHUB_OAUTH_CLIENT_SECRET: 'ghsecretvalue123',
  RESEND_SMTP_API_KEY: 're_supersecretkey',
};

test('the project ref comes from a flag, SUPABASE_PROJECT_REF or SUPABASE_URL, and is checked', () => {
  assert.equal(projectRef(ENV), 'abcdefghijklmnopqrst');
  assert.equal(projectRef({}, 'zzzzzzzzzzzzzzzzzzzz'), 'zzzzzzzzzzzzzzzzzzzz');
  assert.equal(projectRef({ SUPABASE_PROJECT_REF: 'abcdefghijklmnopqrst' }), 'abcdefghijklmnopqrst');
  assert.throws(() => projectRef({}), /project ref/);
  assert.throws(() => projectRef({}, '../etc'), /project ref/);
});

test('a provider is only enabled when all its variables are present, and the rest are reported', () => {
  const { config, skipped } = desiredConfig(ENV, { templates });
  assert.equal(config.external_google_enabled, true);
  assert.equal(config.external_github_enabled, true);
  assert.equal(config.external_apple_enabled, undefined);
  assert.ok(skipped.some((s) => s.startsWith('apple: not set (APPLE_SERVICES_ID')));
  assert.equal(config.smtp_host, 'smtp.resend.com');
  assert.equal(config.smtp_port, '465');
  assert.equal(config.smtp_user, 'resend');
  assert.match(config.smtp_admin_email, /@mail\.nekkoagent\.com$/);
  assert.equal(config.mailer_otp_length, 6);
});

test('redirect URLs are added to what the project already allows, never replacing it', () => {
  const { config } = desiredConfig({}, { current: { uri_allow_list: 'https://keep.example/x, nekko-agent://cloud-callback' }, only: ['urls'], templates });
  assert.equal(config.site_url, 'https://app.nekkoagent.com/account');
  assert.deepEqual(config.uri_allow_list.split(','), ['https://keep.example/x', 'nekko-agent://cloud-callback', 'http://127.0.0.1:*/callback', 'https://nekkoagent.com/account', 'https://app.nekkoagent.com/account']);
});

test('the Apple client secret is an ES256 JWT for the team, key and Services ID that verifies', () => {
  const jwt = appleClientSecret({ teamId: 'TEAM123456', keyId: 'KEY1234567', servicesId: 'dev.nekkolabs.web', privateKey: pem, now: 1_700_000_000_000 });
  const [h, b, s] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', kid: 'KEY1234567', typ: 'JWT' });
  const claims = JSON.parse(Buffer.from(b, 'base64url'));
  assert.equal(claims.iss, 'TEAM123456');
  assert.equal(claims.sub, 'dev.nekkolabs.web');
  assert.equal(claims.aud, 'https://appleid.apple.com');
  assert.equal(claims.exp - claims.iat, 180 * 86400);
  assert.ok(verify('sha256', Buffer.from(`${h}.${b}`), { key: createPublicKey(privateKey), dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
});

test('the code emails show the code, fetch only our own small picture, and keep the em dash out', () => {
  for (const html of Object.values(desiredConfig({}, { only: ['templates'] }).config).filter((v) => typeof v === 'string' && v.includes('<html'))) {
    assert.equal(html.match(/\{\{ \.Token \}\}/g).length, 2, 'the inbox preview and the code itself');
    const [, file] = /<img src="https:\/\/nekkoagent\.com\/email\/([\w-]+-still\.png)"/.exec(html);
    assert.ok(readFileSync(new URL(`../apps/website/email/${file}`, import.meta.url)).length < 10_000);
    assert.equal(html.match(/<img/g).length, 1);
    assert.ok(html.length < 5_000 && !html.includes('\u2014'));
  }
});

test('the diff never prints a secret or a whole template', () => {
  const { config } = desiredConfig(ENV, { templates: { confirmation: 'x'.repeat(500), magicLink: 'y'.repeat(500) } });
  const text = diffConfig({ external_google_enabled: true }, config).map((r) => r.line).join('\n');
  for (const secret of ['GOCSPX-supersecretvalue', 'ghsecretvalue123', 're_supersecretkey']) assert.ok(!text.includes(secret));
  assert.ok(!text.includes('xxxxxxxxxx'));
  assert.match(text, /external_google_secret: not set -> will be set \(value hidden\)/);
  assert.match(text, /mailer_templates_magic_link_content: empty -> 500 chars/);
  assert.ok(!text.includes('external_google_enabled'), 'unchanged keys are not listed');
});

test('scrub hides secrets in an error body', () => {
  assert.equal(scrub('bad token sbp_supersecrettoken here', ['sbp_supersecrettoken']), 'bad token [hidden] here');
});

test('arguments: dry run by default, --apply opts in, bad sections are refused', () => {
  assert.equal(parseArgs([]).apply, false);
  assert.equal(parseArgs(['--apply']).apply, true);
  assert.deepEqual(parseArgs(['--only', 'google,smtp']).only, ['google', 'smtp']);
  assert.throws(() => parseArgs(['--only', 'nope']), /--only takes/);
  assert.throws(() => parseArgs(['--wat']), /Unknown option/);
});

function fakeApi(current = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    return new Response(JSON.stringify(init.method === 'GET' ? current : {}), { status: 200 });
  };
  return { calls, fetchImpl };
}

test('a dry run reads the config and sends nothing', async () => {
  const api = fakeApi();
  const out = [];
  await run([], ENV, { fetchImpl: api.fetchImpl, log: (l) => out.push(l) });
  assert.deepEqual(api.calls.map((c) => c.method), ['GET']);
  assert.equal(api.calls[0].url, 'https://api.supabase.com/v1/projects/abcdefghijklmnopqrst/config/auth');
  const text = out.join('\n');
  assert.match(text, /not applied/);
  assert.ok(!text.includes('GOCSPX-supersecretvalue'));
});

test('--apply patches only the keys that differ', async () => {
  const api = fakeApi({ external_google_enabled: true, site_url: 'https://app.nekkoagent.com/account' });
  await run(['--apply', '--only', 'google,urls'], ENV, { fetchImpl: api.fetchImpl, log: () => {} });
  assert.deepEqual(api.calls.map((c) => c.method), ['GET', 'PATCH']);
  const body = api.calls[1].body;
  assert.equal(body.external_google_enabled, undefined);
  assert.equal(body.site_url, undefined);
  assert.equal(body.external_google_client_id, 'gid.apps.googleusercontent.com');
  assert.equal(body.external_google_secret, 'GOCSPX-supersecretvalue');
});

test('an API failure names the status and hides secrets', async () => {
  const fetchImpl = async () => new Response('invalid sbp_supersecrettoken', { status: 401 });
  await assert.rejects(run([], ENV, { fetchImpl, log: () => {} }), (e) => /401/.test(e.message) && !e.message.includes('sbp_supersecrettoken'));
});
