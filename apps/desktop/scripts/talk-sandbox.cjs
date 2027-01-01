// The composer's last slot (Talk while the box is empty, Send once it is not)
// and one Talk turn: listen, send, read the reply aloud, listen again. A
// synthetic microphone, a stubbed transcriber and a stubbed voice drive the
// real ChatPane composer in a hidden, non-focusable window; nothing is played.
//   NEKKO_LAYOUT_SANDBOX=talk-sandbox.cjs NEKKO_TEST_LABEL=talk node apps/desktop/scripts/layout-evidence-integration.cjs
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
fs.rmSync(path.join(out, 'profile'), { recursive: true, force: true });
app.commandLine.appendSwitch('force-device-scale-factor', '2');
useProfile(app, out);
const report = { captures: [], checks: [], errors: [] };
app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ width: 760, height: 700, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -10000, y: -10000, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const check = (name, value) => { report.checks.push({ name, value: !!value }); };
  const wait = async (name, code) => { for (let i = 0; i < 80; i++) { if (await run(code)) { check(name, true); return; } await sleep(100); } check(name, false); };
  const shot = async (name) => {
    await sleep(350);
    const rect = await run(`(()=>{const b=document.querySelector('.composer-section').getBoundingClientRect();const y=Math.max(0,Math.floor(b.y-8));return {x:Math.max(0,Math.floor(b.x)),y,width:Math.ceil(Math.min(innerWidth,b.width)),height:Math.min(innerHeight-y,Math.ceil(b.height+16))}})()`);
    const file = path.join(out, name + '.png'); fs.writeFileSync(file, (await win.capturePage(rect, { stayHidden: true })).toPNG()); report.captures.push(file);
  };
  const slot = `(document.querySelector('.composer [data-composer-action]')?.dataset.composerAction ?? null)`;
  const phase = (p) => `document.querySelector('[data-voice-strip]')?.dataset.talk === '${p}'`;
  // Every control in the bar stays inside the card, and none covers another.
  const fits = `(() => { const bar = document.querySelector('.composer-bar'); const c = document.querySelector('.composer').getBoundingClientRect(); const b = [...bar.querySelectorAll('button')].map(e => e.getBoundingClientRect()).filter(r => r.width); return b.every(r => r.left >= c.left && r.right <= c.right + 1) && b.every((r, i) => b.slice(i + 1).every(s => r.right <= s.left + 1 || s.right <= r.left + 1)); })()`;
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    report.systemVoices = await run(`new Promise((r) => { const v = () => speechSynthesis.getVoices().map((x) => ({ name: x.name, lang: x.lang, local: x.localService })); if (v().length) return r(v()); speechSynthesis.onvoiceschanged = () => r(v()); setTimeout(() => r(v()), 3000); })`);
    await run(`layoutFixture.bridge.previewContext = async () => ({ items: [{ id: 'c', source: 'conversation', label: 'Conversation', tokens: 42000, included: true }], totalTokens: 42000, budget: 200000, contextWindow: 200000 }); layoutFixture.composerSeed = (r) => { r.mode = 'agent'; }; layoutFixture.showFolderComposer(false, true, 'full', '')`);
    await sleep(900);
    await run(`(() => {
      const f = layoutFixture, s = f.store.getState();
      f.store.setState({ settings: { ...s.settings, voice: { enabled: true, introSeen: true, silenceMs: 600 } } });
      f.spoken = []; f.mics = 0;
      f.bridge.voiceStatus = async () => ({ installed: true });
      f.bridge.voiceTranscribe = async () => 'What changed in the last build?';
      f.bridge.onAgentEvent = (fn) => { f.talkEvent = fn; return () => {}; };
      Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [{ lang: 'en-US', default: true, localService: true }], speak: (u) => { f.spoken.push(u.text); f.finishSpeaking = () => u.onend(); }, cancel: () => {} } });
      window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
      navigator.mediaDevices.getUserMedia = async () => {
        f.mics++;
        const ctx = new AudioContext(), osc = ctx.createOscillator(), gain = ctx.createGain(), dest = ctx.createMediaStreamDestination();
        osc.frequency.value = 220; gain.gain.setValueAtTime(0.1, ctx.currentTime); gain.gain.setValueAtTime(0, ctx.currentTime + 1.5);
        osc.connect(gain); gain.connect(dest); osc.start(); return dest.stream;
      };
    })()`);
    await sleep(300);
    check('empty box: dictation and Talk, no Send', await run(`${slot} === 'talk' && !!document.querySelector('[aria-label="Start listening"]')`));
    check('the context count reads above its bar', await run(`(() => { const m = document.querySelector('[data-context-meter]'); const [n, b] = m.children; return /42k \\/ ~?200k/.test(n.textContent) && n.getBoundingClientRect().bottom <= b.getBoundingClientRect().top; })()`));
    await shot('empty');
    await run(`document.querySelector('.composer [contenteditable]').focus(); document.execCommand('insertText', false, 'Fix the bug'); 0`);
    await wait('typing: Send replaces Talk', `${slot} === 'send'`);
    await shot('typed');
    await run(`document.querySelector('.composer [contenteditable]').focus(); document.execCommand('selectAll'); document.execCommand('delete'); 0`);
    await wait('cleared: Talk is back', `${slot} === 'talk'`);
    // A chat whose reply is ready the moment the turn ends.
    await run(`(() => { const f = layoutFixture; const get = f.bridge.getSession; f.bridge.sendChat = async (o) => { f.sent = o; f.bridge.getSession = async (id) => { const s = await get(id); return s && { ...s, messages: [...s.messages, { id: 'talk-u', role: 'user', content: o.text, createdAt: Date.now() }, { id: 'talk-a', role: 'assistant', content: 'Two **fixes** landed.', createdAt: Date.now() }] }; }; await new Promise((r) => { f.endTurn = r; }); }; })()`);
    await run(`document.querySelector('[data-composer-action="talk"]').click()`);
    await wait('listening', phase('listening')); await shot('listening');
    win.setContentSize(400, 700); await sleep(200); check('fits at 400px while listening', await run(fits)); await shot('listening-400'); win.setContentSize(760, 700);
    await wait('sent what was said', `layoutFixture.sent?.text === 'What changed in the last build?'`);
    await wait('waiting', phase('waiting')); await shot('waiting');
    check('the microphone is closed while the agent works', await run('layoutFixture.mics === 1'));
    await run(`layoutFixture.endTurn(); layoutFixture.talkEvent({ type: 'done', sessionId: layoutFixture.sent.sessionId, messageId: 'talk-a' })`);
    await wait('reads the reply aloud', `${phase('speaking')} && layoutFixture.spoken.join() === 'Two fixes landed.'`); await shot('speaking');
    await run('layoutFixture.finishSpeaking()');
    await wait('listens again', `${phase('listening')} && layoutFixture.mics === 2`);
    await run(`document.querySelector('[aria-label="Stop talking"]').click()`);
    await wait('stopped', `!document.querySelector('[data-voice-strip]')`);
    check('nothing took focus or showed', !win.isVisible() && !win.isFocused());
  } catch (e) { report.errors.push(String(e && e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  const failed = report.checks.filter((c) => !c.value);
  console.log(JSON.stringify({ ...report, checks: report.checks.length, failed }, null, 2));
  app.exit(failed.length || report.errors.length ? 1 : 0);
});
