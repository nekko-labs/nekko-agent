// Synthetic failed-reply checks: a chat reopened after its last turn failed.
// Launch with NEKKO_FIXTURE=failed-reply-fixture.tsx NEKKO_SANDBOX=failed-reply-sandbox.cjs
// node apps/desktop/scripts/chat-search-integration.cjs
// Off-screen, non-focusable, its own profile, network blocked.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through chat-search-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const notice = "document.querySelector('[role=alert]')";
const button = (label) => `[...document.querySelectorAll('[role=alert] button')].find((b) => b.textContent.trim() === '${label}')`;

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((request, done) => done({ cancel: !/^(file:|data:|blob:)/.test(request.url) }));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  const bounds = screen.getAllDisplays().map((display) => display.bounds);
  const win = new BrowserWindow({
    width: 1100, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true,
    x: Math.min(...bounds.map((b) => b.x)) - 1600, y: Math.min(...bounds.map((b) => b.y)) - 1600,
    title: 'Synthetic failed reply verification',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const report = { checks: [], failed: [], errors: [] };
  win.on('focus', () => report.errors.push('Fixture took focus'));
  win.webContents.on('console-message', (details) => { if (details.level === 'error') report.errors.push(details.message); });
  const run = (source) => win.webContents.executeJavaScript(source, true);
  const check = async (name, source) => { (await run(source) ? report.checks : report.failed).push(name); };
  const capture = async (name) => {
    await sleep(250);
    fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG());
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    win.showInactive();
    await sleep(1500);

    await check('the notice is back with the original error', `${notice}?.textContent.includes('Reply failed') && ${notice}.textContent.includes("You've hit your usage limit.")`);
    await check('it offers Retry', `!!${button('Retry')}`);
    await check('it offers Delete last message', `!!${button('Delete last message')}`);
    await capture('reopened');

    await run(`${notice}.querySelector('button[title=Dismiss]').click()`);
    await sleep(400);
    await check('Dismiss hides the notice', `!${notice}`);
    await check('Dismiss clears the saved failure', "integration.calls().length === 1 && integration.calls()[0].patch.turnFailure === null");
    await run('integration.reopen()');
    await sleep(800);
    await check('a dismissed failure stays gone after reopening', `!${notice}`);

    await run('integration.movedOn()');
    await sleep(800);
    await check('a failure the transcript has moved past shows nothing', `!${notice}`);
    await capture('moved-on');

    await run('integration.stopped()');
    await sleep(800);
    await check('a saved Stop reads as paused and offers Retry', `${notice}?.textContent.includes('Reply paused') && !!${button('Retry')}`);
    await capture('stopped');

    await run('integration.cutOff()');
    await sleep(800);
    await check('a transcript ending on a tool result offers Retry with no record', `${notice}?.textContent.includes('Reply interrupted') && !!${button('Retry')}`);
    await capture('cut-off');
    await run(`${notice}.querySelector('button[title=Dismiss]').click()`);
    await sleep(400);
    await check('Dismiss hides the inferred notice', `!${notice}`);
    await run('integration.reopen()');
    await sleep(800);
    await check('a dismissed inferred notice stays gone after reopening', `!${notice}`);

    await run('integration.expired()');
    await sleep(800);
    await check('an expired subscription sign-in is named as such', `${notice}?.textContent.includes('Sign-in expired') && !${notice}.textContent.includes('Reply failed')`);
    await check('it offers Sign in again beside Retry', `!!${button('Sign in again')} && !!${button('Retry')}`);
    await capture('sign-in-expired');
    await run(`${button('Sign in again')}.click()`);
    await sleep(600);
    await check('Sign in again opens the ChatGPT sign-in in the notice', `[...${notice}.querySelectorAll('button')].some((b) => b.textContent.includes('Sign in with ChatGPT'))`);
    await capture('sign-in-expired-open');

    await run('integration.claudeSignedOut()');
    await sleep(800);
    await check('a signed-out Claude Code is named Sign-in expired, not Reply failed', `${notice}?.textContent.includes('Sign-in expired') && !${notice}.textContent.includes('Reply failed')`);
    await check('it says what to fix instead of the /login instructions', `${notice}.textContent.includes('Claude Code is signed out, or its sign-in expired.') && !${notice}.textContent.includes('/login')`);
    await check('Sign in again leads, Retry follows', `${button('Sign in again')}?.classList.contains('btn-primary') && ${button('Retry')}?.classList.contains('btn-outline')`);
    await capture('claude-signed-out');
    await run(`${button('Sign in again')}.click()`);
    await sleep(800);
    await check("Sign in again runs Claude Code's login for the chat's account", "integration.calls().some((c) => c.createTerminal?.claudeAccount === 'work') && integration.calls().some((c) => c.runInTerminal?.[1] === 'claude auth login --claudeai')");
    await check('the sign-in terminal opens under the notice', `!!${notice}.querySelector('[data-notice-sign-in-terminal]')`);
    await capture('claude-sign-in-open');
    await run('integration.claudeLogin()');
    await sleep(3800);
    await check('once Claude Code is signed in the terminal closes and the notice says who', `!${notice}.querySelector('[data-notice-sign-in-terminal]') && ${notice}.textContent.includes('signed in as philip@example.com')`);
    await check('Retry is now the next step', `${button('Retry')}?.classList.contains('btn-primary') && !${button('Sign in again')}`);
    await capture('claude-signed-in');

    await run('integration.badKey()');
    await sleep(800);
    await check('a refused API key offers Fix in Models', `${notice}?.textContent.includes('Sign-in expired') && !!${button('Fix in Models')}`);
    await run(`${button('Fix in Models')}.click()`);
    await sleep(300);
    await check('Fix in Models opens Models', "integration.view() === 'models'");

    await run('integration.running()');
    await sleep(800);
    await check('a run still going is not called interrupted', `!${notice}`);
  } catch (e) {
    report.errors.push(String(e));
  }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.failed.length || report.errors.length ? 1 : 0);
});
