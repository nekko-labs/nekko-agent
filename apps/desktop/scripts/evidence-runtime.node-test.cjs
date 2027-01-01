const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { isolate, useProfile } = require('./evidence-runtime.cjs');

test('evidence profiles are rooted in the chosen run directory', () => {
  for (const sessionData of [false, true]) {
    const paths = {};
    useProfile({ setPath: (key, value) => { paths[key] = value; } }, 'run', { sessionData });
    const profile = path.join('run', 'profile');
    assert.deepEqual(paths, sessionData ? { userData: profile, sessionData: profile } : { userData: profile });
  }
});

test('evidence windows deny permissions and external requests in both modes', () => {
  for (const options of [undefined, { devtools: true }]) {
    let request, permission;
    isolate({ defaultSession: {
      webRequest: { onBeforeRequest: fn => { request = fn; } },
      setPermissionRequestHandler: fn => { permission = fn; },
    } }, options);
    const cancelled = url => request({ url }, result => result.cancel);
    for (const url of ['file:///test', 'blob:x', 'data:,x']) assert.equal(cancelled(url), false);
    for (const url of ['https://example.org', 'http://localhost', 'ws://localhost']) assert.equal(cancelled(url), true);
    assert.equal(cancelled('devtools://test'), !options?.devtools);
    assert.equal(permission(null, 'camera', allowed => allowed), false);
  }
});
