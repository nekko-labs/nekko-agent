// Run through layout-evidence-integration.cjs. Uses the synthetic chat bridge only.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const gif = require('./evidence-gif.cjs');
const out = process.env.NEKKO_INTEGRATION_OUT;
const baseline = Boolean(process.env.NEKKO_TEST_SOURCE) && process.env.NEKKO_STRICT_MOTION !== '1';
app.setPath('userData', path.join(out, 'profile'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ width: 1200, height: 720, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -5000, y: -5000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const run = code => win.webContents.executeJavaScript(code, true);
  const wait = async code => { for (let i = 0; i < 80; i++) { const result = await run(code); if (result) return result; await sleep(50); } throw Error('Timed out: ' + code); };
  const shot = async () => (await win.capturePage(undefined, { stayHidden: true })).toPNG();
  const save = (name, png) => fs.writeFileSync(path.join(out, name + '.png'), png);
  const state = `(() => {
    const rect = s => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && { x: r.x, y: r.y, w: r.width }; };
    return { dock: rect('.composer'), prompt: rect('.msg-user'), chrome: getComputedStyle(document.querySelector('[data-chat-surface] > section header') ?? document.body).opacity,
      count: document.querySelectorAll('.msg-user').length };
  })()`;
  try {
    if (!baseline) {
      const draft = '**Check these**\n\n![Local](/workspace/preview.svg)\n\n![Remote](https://example.test/preview.png)';
      const prompt = '.msg-user [data-chat-search-text]';
      await win.loadFile(path.join(out, 'index.html'));
      await wait('!!window.layoutFixture');
      await run(`(() => {
        const f = layoutFixture;
        f.imageRequests = [];
        localStorage.setItem('nekko.chat.imageSource:example.test', 'always');
        f.bridge.readFile = async file => { f.imageRequests.push(file); return null; };
        f.bridge.fetchRemoteImage = async url => { f.imageRequests.push(url); throw Error('Synthetic image unavailable'); };
        f.bridge.sendChat = async opts => {
          f.lastSend = opts;
          const accepted = await new Promise(resolve => { f.admit = resolve; });
          if (!accepted) return;
          const saved = f.records.find(s => s.id === opts.sessionId);
          saved.messages = [{ id: 'saved-first', role: 'user', content: opts.text, createdAt: Date.now() }];
          saved.clientMessageIds = [opts.clientMessageId];
          f.emitAgent({ sessionId: saved.id, type: 'session_meta', turnStarted: true });
        };
        return f.showFolderComposer(true, true, 'full', ${JSON.stringify(draft)});
      })()`);
      const send = 'document.querySelector(\'[data-composer-action="send"]:enabled\')';
      const checkPending = async () => {
        await wait(`!!layoutFixture.admit && !!document.querySelector(${JSON.stringify(prompt)})`);
        save('first-send-pending-markdown', await shot());
        assert.equal(await run(`document.querySelector(${JSON.stringify(prompt)}).textContent`), draft);
        assert.deepEqual(await run('layoutFixture.imageRequests'), [], 'pending preview must not read or fetch images');
      };
      await wait(`!!${send}`);
      await run(`${send}.click()`);
      await checkPending();
      await run('layoutFixture.admit(false); layoutFixture.admit = null');
      await wait(`!document.querySelector('.msg-user') && !!${send}`);
      assert.deepEqual(await run('layoutFixture.imageRequests'), [], 'refusal must not read or fetch images');
      await run(`${send}.click()`);
      await checkPending();
      await run('layoutFixture.admit(true)');
      await wait(`document.querySelector('.msg-user strong')?.textContent === 'Check these'`);
      await wait(`layoutFixture.imageRequests.includes('/workspace/preview.svg') && layoutFixture.imageRequests.includes('https://example.test/preview.png')`);
    }
    for (const [width, reduced, clean] of [[1200, false, true], [420, false, true], ...(!baseline ? [[1200, true, true], [1200, false, false]] : [])]) {
      win.setContentSize(width, 720);
      await win.loadFile(path.join(out, 'index.html'));
      await win.webContents.debugger.attach('1.3');
      await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] });
      await wait('!!window.layoutFixture');
      await run('layoutFixture.showFolderComposer(' + clean + ', true, "full", "Check the project layout and suggest one improvement.")');
      await wait(`!!document.querySelector('[data-composer-action="send"]:enabled')`);
      await sleep(300);
      // Hold admission until the handoff is complete: a slow host must not stall the UI.
      await run(`void (layoutFixture.bridge.sendChat = async opts => {
        const f = layoutFixture;
        f.lastSend = opts;
        if (!opts.clientMessageId) return;
        if (!${baseline}) await new Promise(resolve => { f.accept = resolve; });
        const saved = f.records.find(s => s.id === opts.sessionId);
        saved.messages = [...saved.messages, { id: 'saved-first', role: 'user', content: opts.text, createdAt: Date.now() }];
        saved.clientMessageIds = [opts.clientMessageId];
        f.emitAgent({ sessionId: saved.id, type: 'session_meta', turnStarted: true });
      })`);
      const from = await run(state);
      if (clean && !reduced) save('first-send-' + width + '-draft', await shot());
      await run(`(() => {
        window.motion = [];
        const animate = Element.prototype.animate;
        Element.prototype.animate = function(frames, options) {
          const anim = animate.call(this, frames, options);
          if ([120, 260].includes(options?.duration) && this.closest('[data-chat-surface]')) { anim.pause(); anim.currentTime = 0; window.motion.push(anim); }
          return anim;
        };
        if (` + baseline + `) {
          const root = document.querySelector('[data-chat-surface]');
          const observer = new MutationObserver(() => { for (const a of root.getAnimations({ subtree: true })) if (a.animationName === 'composer-expand-in' && !window.motion.includes(a)) { a.pause(); a.currentTime = 0; window.motion.push(a); } });
          observer.observe(root, { attributes: true, attributeFilter: ['data-chat-expanding'] });
        }
        document.querySelector('[data-composer-action="send"]').click();
      })()`);
      await wait('!!layoutFixture.lastSend && !document.querySelector("[data-clean-start]") && document.querySelectorAll(".msg-user").length === ' + (clean ? 1 : 2));
      const effects = await run('motion.map(a => a.effect.getKeyframes().map(k => [k.transform, k.translate, k.opacity]))');
      if (clean && !baseline) assert(effects.length >= 2, 'expected handoff effects');
      if (!clean) assert.equal(effects.length, 0, 'follow-up must not animate');
      if (reduced) assert(effects.flat().every(([transform, translate]) => !transform && !translate), 'reduced motion must only fade');
      const states = [];
      const frames = [];
      for (const t of [0, 24, 48, 72, 96, 120, 146, 176, 218, 260, 300]) {
        await run('motion.forEach(a => a.currentTime = ' + t + ')');
        states.push(await run(state));
        if (clean && !reduced) frames.push(await shot());
      }
      if (clean && !reduced && !baseline) {
        assert(Math.abs(states[0].dock.y - from.dock.y) < 1, 'dock starts at the draft: ' + JSON.stringify({ width, from, first: states[0] }));
        assert(states[2].dock.y > states[0].dock.y && states.at(-1).dock.y > states[2].dock.y, 'dock moves down');
        assert(states[0].prompt.y > states[2].prompt.y && states[2].prompt.y > states.at(-1).prompt.y, 'prompt rises');
        assert(Number(states[0].chrome) < Number(states[4].chrome) && states.at(-1).chrome === '1', 'chrome fades in');
      }
      if (frames.length) {
        const name = 'first-send-' + width;
        save(name + '-handoff', frames[2]);
        save(name + '-active', frames.at(-1));
        gif(path.join(out, name + '.gif'), [fs.readFileSync(path.join(out, name + '-draft.png')), ...frames], [90, ...Array(10).fill(3), 90]);
      }
      if (clean && !baseline) {
        assert(await run(`document.body.innerText.includes('Starting chat')`));
        assert.equal(await run(`layoutFixture.records.find(s => s.id === layoutFixture.lastSend.sessionId).messages.length`), 0);
        await run('layoutFixture.accept()');
        await wait(`!document.body.innerText.includes('Starting chat')`);
        assert.equal((await run(state)).count, 1, 'receipt replaces the pending prompt');
      }
      console.log(JSON.stringify({ width, reduced, clean, from, states, effects }));
      win.webContents.debugger.detach();
    }
    assert(!win.isVisible() && !win.isFocused());
    win.destroy(); app.exit(0);
  } catch (error) { console.error(error); win.destroy(); app.exit(1); }
});
