// Google AI plan setup, every screen, and the Claude account step's notice. Real AddProvider, synthetic
// bridge, hidden off-screen non-focusable Electron window. Run through layout-evidence-integration.cjs:
//   NEKKO_TEST_LABEL=subscription-setup NEKKO_LAYOUT_FIXTURE=subscription-setup-fixture.tsx \
//   NEKKO_LAYOUT_SANDBOX=subscription-setup-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Run through layout-evidence-integration.cjs');
const profile = path.join(out, 'profile');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  const win = new BrowserWindow({ width: 760, height: 980, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -12000, y: -12000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  const report = { checks: [], errors: [] };
  win.on('focus', () => report.errors.push('Unexpected window focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 400)); });
  // JSON.stringify leaves <, >, / and U+2028/2029 raw; escape them before splicing into evaluated code.
  const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const check = (name, passed) => { report.checks.push({ name, passed: !!passed }); if (!passed) throw Error(name); };
  const wait = async (code, what) => { for (let i = 0; i < 150; i++) { if (await run(code)) return; await sleep(100); } throw Error(`Timed out: ${what}`); };
  const text = () => run('document.body.innerText');
  const press = (label) => run(`(() => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${js(label)}); if (!b) throw Error('No button ' + ${js(label)}); b.click(); })()`);
  const calls = () => run('window.fixture.fx.calls');
  const set = (s) => run(`window.fixture.fx.status = ${js(s)}`);
  const shot = async (name) => {
    win.webContents.invalidate();
    await run('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    await sleep(250);
    fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
  };
  try {
    fs.cpSync(path.join(__dirname, '../src/renderer/public/providers'), path.join(out, 'providers'), { recursive: true });
    await win.loadFile(path.join(out, 'index.html'));
    await run("document.head.insertAdjacentHTML('beforeend', '<style>*, *::before, *::after { animation: none !important; transition: none !important; }</style>')");

    // Asked for (Agent apps, a click on the card): the plan, its notice and one button.
    await wait('!!document.querySelector("[data-google-plan=ready]")', 'the ready screen');
    const ready = await text();
    check('the plan is the chosen way in', await run('document.querySelector("[data-claude-option=plan]")?.getAttribute("aria-checked") === "true"'));
    check('one button for everything left', ready.includes('Install and sign in'));
    check('the notice names Google and says it is the subscription, not Nekko', ready.includes('goes to Google') && ready.includes('not with Nekko'));
    check('protections wait behind a tap', !(await run('!!document.querySelector("[data-subscription-protections]")')));
    check('no CLI name or install command on the first screen', !ready.includes('agy') && !ready.includes('curl'));
    await shot('google-ready-dark');
    await press('What Nekko does to protect you');
    await wait('!!document.querySelector("[data-subscription-protections]")', 'the protections');
    check('usage sharing off is listed', (await text()).includes('usage sharing turned off'));
    await shot('google-protections-dark');
    await run("window.fixture.theme('light')");
    await sleep(300);
    await shot('google-protections-light');
    win.setContentSize(390, 980);
    await sleep(350);
    check('phone width: no horizontal overflow', await run('document.documentElement.scrollWidth <= innerWidth'));
    await shot('google-protections-light-phone');
    win.setContentSize(760, 980);
    await run("window.fixture.theme('dark')");
    await sleep(300);

    // One press: install, then sign-in, then connected, each on the app's own answer.
    await press('Install and sign in');
    await wait('!!document.querySelector("[data-google-plan=installing]")', 'installing');
    let c = await calls();
    check("Google's installer runs in a titled terminal", c.some((x) => x.run && x.run.includes('antigravity.google/cli/install')) && c.some((x) => x.terminal?.title === 'Install Google AI plan'));
    check('the terminal stays out of sight', !(await run('!!document.querySelector(".claude-terminal")')));
    await shot('google-installing-dark');
    await set({ installed: true, signedIn: false });
    await wait('!!document.querySelector("[data-google-plan=signing-in]")', 'signing in');
    c = await calls();
    check('sign-in starts by itself after the install', c.some((x) => x.run && /agy$/.test(x.run)));
    check('the install terminal is closed', c.some((x) => x.close));
    await shot('google-signing-in-dark');
    await set({ installed: true, signedIn: true });
    await wait('!!document.querySelector("[data-google-plan=connected]")', 'connected');
    c = await calls();
    const saved = c.find((x) => x.saved)?.saved;
    check('connects the plan as acp-antigravity, labelled Gemini', saved?.id === 'acp-antigravity' && saved.kind === 'acp-agent' && saved.acpAgent.appId === 'antigravity' && saved.label === 'Gemini');
    await shot('google-connected-dark');

    // The cloud form's default card is Gemini: it stays on the key and never starts Google's app.
    await run('window.fixture.fx.asked = 0');
    await run("window.fixture.show('google-default')");
    await sleep(800);
    check('as the default card it opens on the key', await run('document.querySelector("[data-claude-option=key]")?.getAttribute("aria-checked") === "true"'));
    check('and asks the app nothing', (await run('window.fixture.fx.asked')) === 0);
    await shot('google-default-key-dark');

    // Claude: the account step carries the same notice, naming Anthropic.
    await run("window.fixture.show('claude')");
    await wait('document.body.innerText.includes("Use this account?")', 'the Claude account step');
    const claude = await text();
    check('Claude notice names Anthropic and Claude Code', claude.includes('goes to Anthropic') && claude.includes('through Claude Code'));
    await press('What Nekko does to protect you');
    await wait('!!document.querySelector("[data-subscription-protections]")', 'Claude protections');
    check('no usage-sharing line for Claude', !(await text()).includes('usage sharing'));
    await shot('claude-account-notice-dark');
  } catch (e) {
    report.errors.push(String(e && e.stack || e));
  } finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    win.destroy();
    app.exit(report.errors.length ? 1 : 0);
  }
});
