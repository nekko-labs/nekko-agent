// Hidden, no-network test of the real question card. No OS picker is opened.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch with layout-evidence-integration.cjs');
const baseline = process.env.NEKKO_CTA_BASELINE === '1';
app.setPath('userData', path.join(out, 'profile'));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_web, _perm, done) => done(false));
  const win = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, backgroundThrottling: false } });
  const run = source => win.webContents.executeJavaScript(source).catch(err => { throw Error(`Renderer failed: ${source}`, { cause: err }); });
  win.webContents.on('console-message', event => { if (event.level === 'error') console.error(event.message); });
  const wait = async expression => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await run(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error(expression);
  };
  const check = async expression => { if (!(await run(expression))) throw Error(expression); };
  const load = async (photo, single = true) => {
    await win.loadFile(path.join(out, 'index.html'));
    await win.webContents.insertCSS('.question-card .fade-in { animation: none !important; opacity: 1 !important; }');
    await wait('!!window.ctaQuestionFixture');
    await run(`ctaQuestionFixture.showQuestion(${photo}, ${single})`);
    await wait('!!document.querySelector(".question-card")');
    await new Promise(resolve => setTimeout(resolve, 250));
  };
  const screenshot = async name => fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
  const stage = async () => {
    await run(`(() => {
      const input = document.querySelector('[data-question-photo] input');
      let clicks = 0;
      input.addEventListener('click', event => { clicks++; event.preventDefault(); });
      document.querySelector('[data-question-photo] button').click();
      if (clicks !== 1) throw Error('Attach photo did not open the input');
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#596d99'; ctx.fillRect(0, 0, 300, 150);
      ctx.fillStyle = '#d9e2f1'; ctx.fillRect(15, 20, 270, 24);
      ctx.fillStyle = '#283557'; ctx.fillRect(25, 26, 180, 10);
      const preview = canvas.toDataURL('image/png').split(',')[1];
      const files = new DataTransfer();
      files.items.add(new File([Uint8Array.from(atob(preview), c => c.charCodeAt(0))], 'toolbar.png', { type: 'image/png' }));
      input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await wait('!!document.querySelector("[data-question-photo] img")');
    await check('ctaQuestionFixture.answers.length === 0');
  };
  try {
    for (const width of [1100, 390]) {
      win.setContentSize(width, 700);
      await load(true);
      await screenshot(`question-photo-${baseline ? 'before' : 'after'}-${width}`);
      await check('document.querySelector("#question-fixture").scrollWidth <= innerWidth');
      if (baseline) {
        await check('!document.querySelector("[data-question-photo]")');
        continue;
      }
      await stage();
      if (width === 1100) await screenshot('question-photo-staged');
      await run('document.querySelector("[data-question-next]").click()');
      await check('ctaQuestionFixture.answers[0].length === 1 && ctaQuestionFixture.answers[0][0].questionId === "q1" && ctaQuestionFixture.answers[0][0].image.startsWith("data:image/png;base64,")');
      await load(true);
      await stage();
      await run('document.querySelector("[data-question-photo] button").click(); document.querySelector(".question-card [role=radio]").click()');
      await wait('document.querySelector(".question-card [role=radio]").getAttribute("aria-checked") === "true"');
      await run('document.querySelector("[data-question-next]").click()');
      await wait('ctaQuestionFixture.answers.length === 1');
      await check('ctaQuestionFixture.answers[0]?.[0]?.labels[0] === "Composer" && !ctaQuestionFixture.answers[0][0].image');
      await load(true, false);
      await stage();
      await run('document.querySelector("[data-question-skip]").click()');
      await wait('!!document.querySelector("[role=checkbox]")');
      await run('document.querySelector("[data-question-back]").click()');
      await wait('!!document.querySelector("[data-question-photo]")');
      await check('!document.querySelector("[data-question-photo] img")');
      await load(true);
      await run('document.querySelector("[data-question-next]").click()');
      await check('ctaQuestionFixture.answers[0].length === 0');
      await load(false);
      await check('!document.querySelector("[data-question-photo]")');
    }
    console.log(`Question photo fixture checks passed (${baseline ? 'base' : 'head'}, wide and narrow).`);
    app.exit(0);
  } catch (err) { console.error(err); app.exit(1); }
});
