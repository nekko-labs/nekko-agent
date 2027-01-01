// Voice Convert (spec/chat/chat-modes-and-configurations.md, Convert): the OpenVoice setup card, the
// panel with its voice row, consent first when making a voice, and a converted reply, in both themes.
// Real ChatPane via the layout fixture; synthetic bridge only. Hidden, off-screen, non-focusable.
//   NEKKO_LAYOUT_SANDBOX=voice-convert-sandbox.cjs NEKKO_TEST_LABEL=voice-convert node apps/desktop/scripts/layout-evidence-integration.cjs
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Use layout-evidence-integration.cjs');
app.commandLine.appendSwitch('force-device-scale-factor', '2');
useProfile(app, out, { sessionData: true });
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const report = { checks: [], captures: [], metrics: {}, errors: [] };
const DESK = { id: 'desk', name: 'Desktop', color: 1, icon: 'desktop', state: 'online', route: 'lan', read: true, change: true };
const wav = (() => { const n = 11025, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(22050, 24); b.writeUInt32LE(44100, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); return 'data:audio/wav;base64,' + b.toString('base64'); })();
const CONSENT = [
  { basis: 'own', statement: 'This is my own voice.' },
  { basis: 'permission', statement: 'I have the permission of the person whose voice this is to make a copy of it and use it.' },
];
const MINE = [
  { id: 'voice_k3x9', name: 'Dad', createdAt: 1766000000000, engine: 'mine', speechSeconds: 24.5, consent: { basis: 'permission', speaker: 'Dad', at: 1766000000000, statement: CONSENT[1].statement } },
  { id: 'voice_p0q1', name: 'My voice', createdAt: 1765000000000, engine: 'mine', speechSeconds: 31.2, consent: { basis: 'own', speaker: null, at: 1765000000000, statement: CONSENT[0].statement } },
];
const KOKORO = ['af_heart:Heart', 'bf_emma:Emma', 'am_adam:Adam'].map((s) => { const [k, n] = s.split(':'); return { id: 'kokoro:' + k, name: n, locale: k.startsWith('b') ? 'en-GB' : 'en-US', sample: 'Warm', engine: 'kokoro' }; });
const CONVERTED = [
  { id: 'u1', role: 'user', content: 'Convert talk.m4a to Emma (Kokoro)', createdAt: 1766000000000 },
  { id: 'a1', role: 'assistant', content: '', createdAt: 1766000014000, audio: [{ src: wav, mime: 'audio/wav', name: 'converted.mp3' }],
    spoken: { task: 'convert', engine: 'openvoice', voiceId: 'kokoro:bf_emma', speed: 1, format: 'mp3', askedFormat: 'mp3', ms: 13800, parts: [],
      convert: { source: 'talk.m4a', voice: 'Emma (Kokoro)', kind: 'audio', seconds: 12.2, chunks: 1, device: 'mps' } } },
  { id: 'u2', role: 'user', content: 'Convert launch.mp4 to Dad', createdAt: 1766000020000 },
  { id: 'a2', role: 'assistant', content: '', createdAt: 1766000060000,
    spoken: { task: 'convert', engine: 'openvoice', voiceId: 'voice_k3x9', speed: 1, format: 'mp4', askedFormat: 'mp3', ms: 39000, parts: [],
      convert: { source: 'launch.mp4', voice: 'Dad', kind: 'video', path: '/Users/me/Movies/launch - Dad.mp4', seconds: 61, chunks: 4, device: 'mps' } } },
];
// `ready` is whether OpenVoice is installed; `voices` what the person has made.
const SCENARIOS = [
  { name: 'convert-setup', ready: false, voices: [], voice: undefined, open: 'panel' },
  { name: 'convert-installing', ready: false, voices: [], voice: undefined, open: 'panel', installing: true },
  { name: 'convert-ready', ready: true, voices: MINE, voice: 'voice_k3x9', open: 'panel' },
  { name: 'convert-voices', ready: true, voices: MINE, voice: 'voice_k3x9', open: 'persona' },
  { name: 'convert-library', ready: true, voices: MINE, voice: 'voice_k3x9', open: 'library' },
  { name: 'convert-consent', ready: true, voices: MINE, voice: undefined, open: 'consent' },
  { name: 'convert-consent-permission', ready: true, voices: MINE, voice: undefined, open: 'consent-permission' },
  { name: 'convert-clip', ready: true, voices: MINE, voice: undefined, open: 'clip' },
  { name: 'convert-reply', ready: true, voices: MINE, voice: 'kokoro:bf_emma', open: 'reply' },
];
const THEMES = [{ name: 'dark', theme: 'dark', preset: 'x-plum-dark' }, { name: 'light', theme: 'light', preset: 'x-plum-white' }];
const STILL = '*,*::before,*::after{transition:none!important;animation:none!important}';

app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ width: 1000, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -10000, y: -10000, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('show', () => report.errors.push('Became visible'));
  win.on('focus', () => report.errors.push('Took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push('console: ' + String(e.message).slice(0, 300)); });
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const check = (name, value) => { report.checks.push({ name, value: !!value }); };
  const shot = async (name, rect) => {
    for (let i = 0; i < 3; i++) { win.webContents.invalidate(); await sleep(80); await win.capturePage({ x: 0, y: 0, width: 4, height: 4 }, { stayHidden: true }); }
    const file = path.join(out, name + '.png');
    fs.writeFileSync(file, (await win.capturePage(rect, { stayHidden: true })).toPNG());
    report.captures.push(file);
  };
  const still = () => run(`(()=>{let s=document.getElementById('still-capture');if(!s){s=document.createElement('style');s.id='still-capture';document.head.appendChild(s);}s.textContent=${js(STILL)};})()`);
  const click = (sel) => run(`document.querySelector(${js(sel)})?.click(); 0`);
  const whole = { x: 0, y: 0, width: 1000, height: 760 };
  try {
    for (const theme of THEMES) for (const sc of SCENARIOS) {
      const label = `${sc.name}-${theme.name}`;
      // The voice lists are cached per page, so each scenario starts from a fresh page.
      await win.loadFile(path.join(out, 'index.html'));
      for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
      await run(`(()=>{const h=document.documentElement;const off=()=>h.removeAttribute('data-app-inactive');off();new MutationObserver(off).observe(h,{attributes:true,attributeFilter:['data-app-inactive']})})()`);
      for (const k of ['image', 'video']) await run(`localStorage.setItem(${js('nekko.media-intro.' + k + '.v1')}, 'seen'); 0`);
      await run(`localStorage.setItem('nekko.pieces', JSON.stringify({ mode: 'show', context: 'show', computers: 'show' })); 0`);
      win.setContentSize(1000, 760);
      const seed = `r.chatType = 'voice'; r.configurationsOpen = true; r.voiceParams = { task: 'convert', format: 'mp3'${sc.voice ? `, voiceId: ${js(sc.voice)}` : ''} };${sc.open === 'reply' ? ` r.configurationsOpen = false; r.messages = ${js(CONVERTED)};` : ''}`;
      await run(`layoutFixture.composerSeed = (r) => { ${seed} r.mode = 'agent'; }; 0`);
      const pack = { id: 'openvoice', label: 'OpenVoice (voice conversion)', version: 'openvoice-v2', licence: 'MIT, BSD-3-Clause, PSF-2.0', notice: '', bytes: 237_800_000, installed: sc.ready, installing: !!sc.installing, finishing: false, progress: sc.installing ? 0.46 : 0, error: null };
      const kokoro = { id: 'kokoro', label: 'Kokoro voices', version: 'k', licence: 'Apache-2.0', notice: '', bytes: 165566071, installed: true, installing: false, progress: 0, error: null };
      await run(`(()=>{const n=window.nekko;
        n.voiceSystemVoices=async()=>({engine:'kokoro',kokoro:true,voices:${js(KOKORO)}});
        n.voicePacks=async()=>({packs:[${js(kokoro)},${js(pack)}],ffmpeg:{path:'/x/ffmpeg',source:'pack'}});
        n.voiceConvertVoices=async()=>({voices:${js(sc.voices)},consent:${js(CONSENT)},openvoice:${js(sc.ready)},ffmpeg:true});})(); 0`);
      await run(`layoutFixture.showFolderComposer(false, false, 'full', '')`);
      await sleep(200);
      await run(`layoutFixture.showFolderComposer(false, true, 'full', '')`);
      await sleep(400);
      await run(`(()=>{const s=layoutFixture.store;s.setState({computers:${js([DESK])}, computerCatalogs:{}, settings:{...s.getState().settings, experimental:{...(s.getState().settings?.experimental||{}), voice:true}, theme:${js(theme.theme)}, themePreset:${js(theme.preset)}}});})()`);
      await run(`document.documentElement.dataset.theme=${js(theme.theme)}; document.documentElement.dataset.preset=${js(theme.preset)}; 0`);
      await sleep(900);
      await still();
      const m = await run(`(() => ({
        panel: !!document.querySelector('[data-configurations-panel]'),
        persona: document.querySelector('[data-config-persona]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
        setup: document.querySelector('[data-openvoice-setup]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
        pitch: document.body.innerText.includes('Keep my pitch'),
        note: document.querySelector('[data-voice-convert-note]')?.innerText ?? null,
        settings: [...document.querySelectorAll('[data-voice-setting]')].map((e) => e.getAttribute('data-voice-setting')),
        spoken: [...document.querySelectorAll('[data-spoken-settings]')].map((e) => e.innerText),
        saved: document.querySelector('[data-converted-file]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
        audio: document.querySelectorAll('[data-narration] audio').length,
        chip: document.querySelector('[data-configurations-trigger]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
      }))()`);
      report.metrics[label] = m;
      check(label + ': no Keep my pitch', !m.pitch);
      if (sc.voice === 'voice_k3x9') check(label + ': the chip names the target voice', /^Dad · Convert/.test(m.chip || ''));
      if (!sc.voice) check(label + ': the chip asks for a voice', /^Choose a voice · Convert/.test(m.chip || ''));
      const section = await run(`(()=>{const e=document.querySelector('.composer-section')||document.querySelector('.composer');const b=e.getBoundingClientRect();return {x:Math.max(0,Math.floor(b.x)),y:Math.max(0,Math.floor(b.y-8)),width:Math.ceil(Math.min(b.width+16,innerWidth)),height:Math.ceil(b.height+16)}})()`);
      section.height = Math.min(section.height, 760 - section.y);
      if (sc.open === 'panel' || sc.open === 'reply') await shot(label, sc.open === 'reply' ? whole : section);
      if (sc.name === 'convert-setup') {
        check(label + ': the card says size and licence, and offers Get it', /238 MB/.test(m.setup || '') && /MIT/.test(m.setup || '') && await run(`!!document.querySelector('[data-pack-install="openvoice"]')`));
        check(label + ': the footer says what is missing', /Get OpenVoice/.test(m.note || ''));
        check(label + ': file type is the only setting', JSON.stringify(m.settings) === JSON.stringify(['File type']));
      }
      if (sc.name === 'convert-installing') check(label + ': progress shows', await run(`!!document.querySelector('[data-pack-progress="openvoice"]')`));
      if (sc.name === 'convert-ready') {
        check(label + ': no setup card once installed', !m.setup);
        check(label + ': the persona names the voice', /Dad/.test(m.persona || ''));
      }
      if (sc.open === 'persona') {
        await click('[data-config-persona]'); await sleep(400); await still();
        await shot(label, whole);
        check(label + ': my voices and Kokoro are both listed', await run(`!!document.querySelector('[data-voice-option="voice_p0q1"]') && !!document.querySelector('[data-voice-option="kokoro:bf_emma"]') && !!document.querySelector('[data-voice-option="manage"]')`));
      }
      if (['library', 'consent', 'consent-permission', 'clip'].includes(sc.open)) {
        await click('[data-config-persona]'); await sleep(300);
        await click('[data-voice-option="manage"]'); await sleep(400);
        if (sc.open === 'library') {
          await still(); await shot(label, whole);
          check(label + ': lists voices with how each was allowed, rename and delete', await run(`document.querySelectorAll('[data-made-voice]').length === 2 && document.querySelector('[data-voice-library]').innerText.includes('Dad, with permission')`));
        } else {
          await click('[data-make-voice-open]'); await sleep(400);
          if (sc.open === 'consent') {
            await still(); await shot(label, whole);
            check(label + ': consent is the first step, Continue is off', await run(`!!document.querySelector('[data-voice-consent]') && document.querySelector('[data-consent-continue]').disabled && !document.querySelector('[data-voice-clip]')`));
          } else if (sc.open === 'consent-permission') {
            await click('[data-consent-basis="permission"]'); await sleep(150);
            await run(`(()=>{const e=document.querySelector('[data-consent-confirm]'); e.click(); 0})()`); await sleep(200);
            await still(); await shot(label, whole);
            check(label + ': asks whose voice, Continue still off', await run(`!!document.querySelector('[data-consent-speaker]') && document.querySelector('[data-consent-continue]').disabled`));
          } else {
            await run(`document.querySelector('[data-consent-confirm]').click(); 0`); await sleep(200);
            await click('[data-consent-continue]'); await sleep(300);
            await still(); await shot(label, whole);
            check(label + ': the clip step follows consent', await run(`!!document.querySelector('[data-voice-clip]') && document.querySelector('[data-voice-make]').disabled`));
          }
        }
      }
      if (sc.open === 'reply') {
        check(label + ': the reply plays and names source and voice', m.audio === 1 && m.spoken.some((t) => t.startsWith('Converted talk.m4a to Emma (Kokoro)')));
        check(label + ': the video result points to the saved file', /launch - Dad\.mp4/.test(m.saved || '') && m.spoken.some((t) => t.startsWith('Converted launch.mp4 to Dad')));
      }
    }
    report.background = { visible: win.isVisible(), focusable: win.isFocusable(), bounds: win.getBounds() };
    if (report.background.visible) throw Error('Unsafe window state');
  } catch (e) { report.errors.push(String(e.stack || e)); }
  finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    const failed = report.checks.filter((c) => !c.value);
    console.log(JSON.stringify({ captures: report.captures.length, failed, errors: report.errors }, null, 2));
    win.destroy();
    app.exit(report.errors.some((e) => !/^console:/.test(e)) || failed.length ? 1 : 0);
  }
});
