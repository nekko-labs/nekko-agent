// Settings > Voice downloads (spec/chat/chat-modes-and-configurations.md, Kokoro voices and ffmpeg):
// the downloads, and which ffmpeg Voice runs, found, chosen or none. Synthetic bridge only. Hidden, off-screen, non-focusable.
//   NEKKO_LAYOUT_SANDBOX=voice-downloads-sandbox.cjs NEKKO_TEST_LABEL=voice-downloads node apps/desktop/scripts/layout-evidence-integration.cjs
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
useProfile(app, out);
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const report = { captures: [], checks: [], errors: [] };
const PACKS = [
  { id: 'kokoro', label: 'Kokoro voices', version: 'sherpa-onnx v2.0.4 + kokoro-int8-multi-lang-v1_0', licence: 'Apache-2.0', notice: 'Kokoro-82M by hexgrad; sherpa-onnx by k2-fsa.', bytes: 165566071, installed: true, installing: false, progress: 0, error: null },
  { id: 'ffmpeg', label: 'ffmpeg (LGPL)', version: '8.1.4', licence: 'LGPL', notice: 'FFmpeg is a trademark of Fabrice Bellard. This build is LGPL-only and runs as a separate program; its source is published with it.', bytes: 56519780, installed: false, installing: false, progress: 0, error: null },
];
const CASES = [
  { name: 'found', ffmpeg: { path: '/opt/homebrew/bin/ffmpeg', source: 'system' }, chosen: undefined, expect: 'found on this computer' },
  { name: 'chosen', ffmpeg: { path: '/Users/me/bin/ffmpeg', source: 'setting' }, chosen: '/Users/me/bin/ffmpeg', expect: 'chosen below' },
  { name: 'none', ffmpeg: null, chosen: undefined, expect: 'MP3 files, edits and voice overs need it' },
];
app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ width: 1100, height: 820, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('took focus'));
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const shot = async (name) => { const f = path.join(out, `${name}.png`); fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(f); };
  const check = async (name, expression) => { const ok = await run(expression); report.checks.push({ name, ok }); if (!ok) throw Error(name); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    for (const c of CASES) {
      await run(`(async () => { const f = layoutFixture; f.bridge.voicePacks = async () => ({ packs: ${js(PACKS)}, ffmpeg: ${js(c.ffmpeg)} });
        const s = await f.bridge.updateSettings({ voice: { ...(f.store.getState().settings?.voice || {}), ffmpegPath: ${js(c.chosen ?? null)} || undefined } });
        f.store.setState({ settings: s, view: 'settings' }); })()`);
      await sleep(400);
      await run(`[...document.querySelectorAll('nav[aria-label="Settings sections"] .settings-nav-item')].find((x) => x.textContent.trim() === 'General')?.click()`);
      for (let i = 0; i < 40 && !(await run("!!document.querySelector('[data-ffmpeg-row]')")); i++) await sleep(100);
      await sleep(1300);
      await run("document.querySelector('[data-voice-pack]')?.closest('section')?.scrollIntoView({ block: 'start' })");
      await sleep(200);
      await shot(`voice-downloads-${c.name}`);
      await check(`${c.name}: says where ffmpeg came from`, `document.querySelector('[data-ffmpeg-in-use]')?.textContent.includes(${js(c.expect)})`);
      await check(`${c.name}: both downloads listed`, "document.querySelectorAll('[data-voice-pack]').length === 2");
      await check(`${c.name}: Clear only for a chosen path`, `!![...document.querySelectorAll('[data-ffmpeg-row] button')].find((b) => b.textContent === 'Clear') === ${!!c.chosen}`);
      await run("layoutFixture.store.setState({ view: 'command' })"); await sleep(200);
    }
    report.visible = win.isVisible();
    if (report.visible) throw Error('fixture became visible');
  } catch (e) { report.errors.push(String(e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.errors.length ? 1 : 0);
});
