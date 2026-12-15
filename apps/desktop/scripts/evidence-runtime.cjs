// Shared by the hidden Electron evidence launchers. Scenarios own their windows,
// capture timing and assertions; never use a normal profile as a fallback.
const path = require('node:path');

function outputDir(message = 'Launch through layout-evidence-integration.cjs') {
  const out = process.env.NEKKO_INTEGRATION_OUT;
  if (!out) throw Error(message);
  return out;
}

function useProfile(app, dir, { sessionData = false } = {}) {
  const profile = path.join(dir, 'profile');
  app.setPath('userData', profile);
  if (sessionData) app.setPath('sessionData', profile);
}

// Called after app.whenReady(), before creating the capture window.
function isolate(session, { devtools = false } = {}) {
  const local = devtools ? /^(file:|data:|blob:|devtools:)/ : /^(file:|data:|blob:)/;
  session.defaultSession.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !local.test(url) }));
  session.defaultSession.setPermissionRequestHandler((_window, _permission, done) => done(false));
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

module.exports = { outputDir, useProfile, isolate, sleep };
