// The files that let the iPhone and Android apps use passkeys for nekkoagent.com (#4655, decision 0176):
// /.well-known/apple-app-site-association (webcredentials) and /.well-known/assetlinks.json (get_login_creds).
// Both must be served as JSON, directly, with no redirect or rewrite in front of them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createWebsiteServer } from './serve-website.mjs';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const vercel = JSON.parse(read('vercel.json'));

// The one value this repo cannot know yet: the SHA-256 of the Android release signing certificate.
// Until it is filled in, the file carries this name and the release is blocked (see the PR).
const PLACEHOLDER = 'REPLACE_WITH_ANDROID_RELEASE_SIGNING_CERT_SHA256';
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

test('apple-app-site-association names the iPhone app for webcredentials, from the Xcode project', () => {
  const aasa = JSON.parse(read('apps/website/.well-known/apple-app-site-association'));
  assert.deepEqual(Object.keys(aasa), ['webcredentials']);
  const bundle = /PRODUCT_BUNDLE_IDENTIFIER: (dev\.nekkolabs\.nekkoagent)\n\s+PRODUCT_NAME: NekkoNative/.exec(read('apps/ios/project.yml'))?.[1];
  assert.ok(bundle, 'the app target keeps its bundle id');
  assert.deepEqual(aasa.webcredentials.apps.length, 1);
  assert.match(aasa.webcredentials.apps[0], new RegExp(`^[0-9A-Z]{10}\\.${bundle.replaceAll('.', '\\.')}$`));
});

test('the iPhone entitlements carry webcredentials:nekkoagent.com', () => {
  assert.match(read('apps/ios/App/NekkoNative.entitlements'), /<key>com\.apple\.developer\.associated-domains<\/key>\s*<array>\s*<string>webcredentials:nekkoagent\.com<\/string>\s*<\/array>/);
});

test('assetlinks.json names the Android package, with a real fingerprint or the named placeholder', () => {
  const links = JSON.parse(read('apps/website/.well-known/assetlinks.json'));
  assert.equal(links.length, 1);
  assert.deepEqual(links[0].relation, ['delegate_permission/common.get_login_creds']);
  assert.equal(links[0].target.namespace, 'android_app');
  const applicationId = /applicationId = "([^"]+)"/.exec(read('apps/android/app/build.gradle.kts'))[1];
  assert.equal(links[0].target.package_name, applicationId);
  for (const f of links[0].target.sha256_cert_fingerprints) assert.ok(f === PLACEHOLDER || FINGERPRINT.test(f), `not a SHA-256 fingerprint: ${f}`);
  const pending = links[0].target.sha256_cert_fingerprints.includes(PLACEHOLDER);
  if (pending) console.log(`release blocker: assetlinks.json still has ${PLACEHOLDER}`);
});

test('Vercel serves both files as JSON and nothing redirects or rewrites them', () => {
  for (const path of ['/.well-known/apple-app-site-association', '/.well-known/assetlinks.json']) {
    const rule = vercel.headers.find((h) => h.source === path);
    assert.ok(rule, `${path} has a headers rule`);
    assert.equal(rule.headers.find((h) => h.key === 'Content-Type')?.value, 'application/json');
    // A redirect is allowed only for the other hosts (www and old domains), never for nekkoagent.com itself.
    for (const r of vercel.redirects ?? []) {
      const reaches = r.source === path || (r.source === '/:path*' && !r.has);
      assert.ok(!reaches || r.has?.some((c) => c.type === 'host'), `${path} must not redirect: ${JSON.stringify(r)}`);
    }
    for (const r of vercel.rewrites ?? []) assert.notEqual(r.source, path);
  }
});

test('the site serves both files with a JSON content type, no redirect', async () => {
  const server = createWebsiteServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    for (const path of ['/.well-known/apple-app-site-association', '/.well-known/assetlinks.json']) {
      const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { redirect: 'manual' });
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get('content-type'), 'application/json', path);
      JSON.parse(await res.text());
    }
  } finally {
    server.close();
  }
});
