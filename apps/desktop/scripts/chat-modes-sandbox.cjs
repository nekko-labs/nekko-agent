// Chat modes (spec/chat/chat-modes-and-configurations.md): the mode in the bar,
// Configurations and the model in the row under it, for Chat, Photo and Voice,
// plus the mode menu and Voice's Configurations panel open, and a narration reply. Real ChatPane via
// the layout fixture; synthetic bridge only. Hidden, off-screen, non-focusable.
//   NEKKO_LAYOUT_SANDBOX=chat-modes-sandbox.cjs NEKKO_TEST_LABEL=chat-modes node apps/desktop/scripts/layout-evidence-integration.cjs
// Baseline: add NEKKO_TEST_SOURCE=<base worktree> NEKKO_TEST_LABEL=composer-before (records metrics, skips assertions).
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Use layout-evidence-integration.cjs');
const before = !!process.env.NEKKO_TEST_SOURCE;
app.commandLine.appendSwitch('force-device-scale-factor', '2');
useProfile(app, out, { sessionData: true });
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const report = { before, checks: [], captures: [], metrics: {}, errors: [] };
const DESK = { id: 'desk', name: 'Desktop', color: 1, icon: 'desktop', state: 'online', route: 'lan', read: true, change: true };
// A narration reply: half a second of silence as a real WAV, with its script by part.
const wav = (() => { const n = 11025, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(22050, 24); b.writeUInt32LE(44100, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); return 'data:audio/wav;base64,' + b.toString('base64'); })();
const SCRIPT = '# Welcome\nThis guide sets up **Nekko Agent** on a new Mac.\n\n# Install\nDownload the app and open it.\n\n```sh\nbrew install nekko\n```';
const NARRATION = [
  { id: 'u1', role: 'user', content: SCRIPT, createdAt: 1766000000000 },
  { id: 'a1', role: 'assistant', content: '', createdAt: 1766000004000, audio: [{ src: wav, mime: 'audio/wav', name: 'narration.wav' }],
    spoken: { task: 'narrate', engine: 'system', voiceId: 'Samantha', speed: 1, format: 'm4a', askedFormat: 'mp3', ms: 3400,
      parts: [{ title: 'Welcome', text: 'Welcome. This guide sets up Nekko Agent on a new Mac.' }, { title: 'Install', text: 'Install. Download the app and open it.' }] } },
];
// A voice over reply: half a second of silence as the "video" (a WAV in a video slot is enough to draw the player), the SRT, two lines that did not fit.
const VOICEOVER = [
  { id: 'u1', role: 'user', content: 'Explain the Models page to a first-time user\n\nmodels-page-demo.mp4', createdAt: 1766000000000 },
  { id: 'a1', role: 'assistant', content: '', createdAt: 1766000030000, audio: [{ src: wav, mime: 'audio/wav', name: 'models-page-demo (voice over).mp4' }],
    voiceOver: { task: 'voiceover', source: 'models-page-demo.mp4', engine: 'kokoro', voiceId: 'kokoro:af_heart', words: 'write', from: 'model', timing: 'matched', original: 'lower', subtitles: true, speed: 1, format: 'mp4', video: false, encoder: null, seconds: 48, targetLufs: -14, afterLufs: -14, ms: 21000,
      lines: [{ start: 0, end: 8.6, text: 'This is Models: everything that can answer, draw or speak.', tempo: 1.1 }, { start: 9, end: 20, text: 'Voice models live under their own tab.', tempo: 0.9 }, { start: 21, end: 30, text: 'Pick one and it is ready in the composer.', tempo: 1.25 }],
      didNotFit: [{ line: 3, start: 21, text: 'Pick one and it is ready in the composer.', over: 1.4, cut: false }],
      files: [{ format: 'srt', name: 'models-page-demo (voice over).srt', mime: 'application/x-subrip', src: 'data:application/x-subrip;base64,AA==' }], path: null } },
];
// A transcript reply (Transcribe): paragraphs by speaker with their times, and the TXT and SRT downloads.
const PARAS = [
  { start: 4, end: 8, speaker: 'Speaker 1', text: 'Let\u2019s start with the release.' },
  { start: 9, end: 16, speaker: 'Speaker 2', text: 'Voice ships behind the flag this week. Transcribe and Narrate are in, Convert waits for the consent step.' },
  { start: 17, end: 21, speaker: 'Speaker 1', text: 'And Convert needs the consent step first.' },
  { start: 64, end: 72, speaker: 'Speaker 3', text: 'I can take the docs. I will have the page up by Thursday.' },
];
const TRANSCRIPT = [
  { id: 'u1', role: 'user', content: 'Transcribe sync-2026-12-17.mp4', createdAt: 1766000000000 },
  { id: 'a1', role: 'assistant', createdAt: 1766000042000, content: PARAS.map((p) => `[00:00:${String(p.start).padStart(2, '0')}] ${p.speaker}: ${p.text}`).join('\n\n'),
    transcript: { task: 'transcribe', engine: 'whisper-base', source: 'sync-2026-12-17.mp4', language: null, duration: 3130, speakers: 3, timestamps: true, ms: 41000,
      segments: PARAS, paragraphs: PARAS,
      files: [{ format: 'txt', name: 'sync-2026-12-17.txt', mime: 'text/plain', src: 'data:text/plain;base64,AA==' }, { format: 'srt', name: 'sync-2026-12-17.srt', mime: 'application/x-subrip', src: 'data:application/x-subrip;base64,AA==' }] } },
];
// An edited recording: the file back with its steps and the before and after line.
const EDITED = [
  { id: 'u2', role: 'user', content: 'Edit episode-12-raw.wav', createdAt: 1766000000000 },
  { id: 'a2', role: 'assistant', content: '', createdAt: 1766000006000, audio: [{ src: wav, mime: 'audio/wav', name: 'episode-12-raw (edited).mp3' }],
    edited: { task: 'edit', source: 'episode-12-raw.wav', steps: ['fillers', 'denoise', 'pauses', 'loudness'], fillers: 7, noise: 'medium', maxPause: 1, format: 'mp3', askedFormat: 'mp3', video: false,
      beforeSeconds: 2472.3, afterSeconds: 2260, beforeLufs: -27.6, afterLufs: -16, targetLufs: -16, ms: 41000 } },
];
// `open` is how the chat was left (Configurations panel unfolded or folded); `models` is what the engine lists.
const SCENARIOS = [
  { name: 'chat', seed: "r.chatType = undefined;" },
  { name: 'photo', seed: "r.chatType = 'image'; r.configurationsOpen = true; r.imageParams = { width: 1024, height: 576, steps: 8, cfgScale: 1, seed: -1 };", models: 'image' },
  { name: 'photo-folded', seed: "r.chatType = 'image'; r.configurationsOpen = false; r.imageParams = { width: 1024, height: 576, steps: 8, cfgScale: 1, seed: -1, modelId: 'flux2-klein-4b' };", models: 'image' },
  { name: 'photo-setup', seed: "r.chatType = 'image'; r.configurationsOpen = true;", models: 'none' },
  { name: 'video', seed: "r.chatType = 'video'; r.configurationsOpen = true; r.imageParams = { width: 1024, height: 576, steps: 30, cfgScale: 5, seed: -1 };", models: 'video' },
  { name: 'video-folded', seed: "r.chatType = 'video'; r.configurationsOpen = false; r.imageParams = { width: 1024, height: 576, steps: 30, cfgScale: 5, seed: -1, modelId: 'wan22-ti2v-5b' };", models: 'video' },
  { name: 'voice', seed: "r.chatType = 'voice'; r.configurationsOpen = true; r.voiceParams = { task: 'narrate', voiceId: 'Samantha' };" },
  { name: 'voice-folded', seed: "r.chatType = 'voice'; r.configurationsOpen = false; r.voiceParams = { task: 'narrate', voiceId: 'Samantha' };" },
  { name: 'voice-narration', seed: `r.chatType = 'voice'; r.configurationsOpen = false; r.voiceParams = { task: 'narrate', voiceId: 'Samantha' }; r.messages = ${js(NARRATION)};`, window: true },
  { name: 'voice-transcribe', seed: "r.chatType = 'voice'; r.configurationsOpen = true; r.voiceParams = { task: 'transcribe' };" },
  { name: 'voice-transcribe-setup', txMissing: true, seed: "r.chatType = 'voice'; r.configurationsOpen = true; r.voiceParams = { task: 'transcribe' };" },
  { name: 'voice-transcript', seed: `r.chatType = 'voice'; r.configurationsOpen = false; r.voiceParams = { task: 'transcribe' }; r.messages = ${js(TRANSCRIPT)};`, window: true },
  { name: 'voice-over', seed: "r.chatType = 'voice'; r.configurationsOpen = true; r.voiceParams = { task: 'voiceover' };" },
  { name: 'voice-overed', seed: `r.chatType = 'voice'; r.configurationsOpen = false; r.voiceParams = { task: 'voiceover' }; r.messages = ${js(VOICEOVER)};`, window: true },
  { name: 'voice-edit', seed: "r.chatType = 'voice'; r.configurationsOpen = true; r.voiceParams = { task: 'edit' };" },
  { name: 'voice-edit-setup', txMissing: true, seed: "r.chatType = 'voice'; r.configurationsOpen = true; r.voiceParams = { task: 'edit' };" },
  { name: 'voice-edited', seed: `r.chatType = 'voice'; r.configurationsOpen = false; r.voiceParams = { task: 'edit' }; r.messages = ${js(EDITED)};`, window: true },
];
const PANEL_HEIGHTS = {};
const THEMES = [{ name: 'dark', theme: 'dark', preset: 'x-plum-dark' }, { name: 'light', theme: 'light', preset: 'x-plum-white' }];
const STILL = '*,*::before,*::after{transition:none!important;animation:none!important}';

app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ width: 1000, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -10000, y: -10000, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('show', () => report.errors.push('Became visible'));
  win.on('focus', () => report.errors.push('Took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push('console: ' + String(e.message).slice(0, 300)); });
  const run = code => win.webContents.executeJavaScript(code, true);
  const check = (name, value) => { report.checks.push({ name, value: !!value }); };
  const shot = async (name, rect) => {
    for (let i = 0; i < 3; i++) { win.webContents.invalidate(); await sleep(80); await win.capturePage({ x: 0, y: 0, width: 4, height: 4 }, { stayHidden: true }); }
    const file = path.join(out, name + '.png');
    fs.writeFileSync(file, (await win.capturePage(rect, { stayHidden: true })).toPNG());
    report.captures.push(file);
  };
  const still = () => run(`(()=>{let s=document.getElementById('still-capture');if(!s){s=document.createElement('style');s.id='still-capture';document.head.appendChild(s);}s.textContent=${js(STILL)};})()`);
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    await run(`(()=>{const h=document.documentElement;const off=()=>h.removeAttribute('data-app-inactive');off();new MutationObserver(off).observe(h,{attributes:true,attributeFilter:['data-app-inactive']})})()`);
    for (const k of ['image', 'video']) await run(`localStorage.setItem(${js('nekko.media-intro.' + k + '.v1')}, 'seen'); 0`);
    await run(`localStorage.setItem('nekko.pieces', JSON.stringify({ mode: 'show', context: 'show', computers: 'show' })); 0`);
    await sleep(600);
    for (const theme of THEMES) for (const sc of SCENARIOS) {
      const label = `${sc.name}-${theme.name}`;
      win.setContentSize(1000, 760);
      await run(`layoutFixture.composerSeed = (r) => { ${sc.seed} r.mode = 'agent'; }; 0`);
      // Photo lists one local image model, with its engine installed.
      await run(`(()=>{const n=window.nekko;const kind=${js(sc.models || 'image')};n.engineModels=async()=>kind==='none'?[]:kind==='video'?[{id:'wan22-ti2v-5b',name:'Wan 2.2 TI2V 5B',modality:'image',sizeBytes:5.2e9}]:[{id:'flux2-klein-4b',name:'FLUX.2 klein 4B',modality:'image',sizeBytes:4.1e9}];n.engineStatus=async()=>({diffusionInstall:{binPath:'/x/sd-server'}});n.engineImageCompanions=async(id)=>({ready:true,label:id,files:[],missingBytes:0,defaults:{steps:4,cfgScale:1},capabilities:id==='wan22-ti2v-5b'?['video']:['create','edit']});n.voiceSystemVoices=async()=>({engine:'system',kokoro:false,voices:[{id:'Samantha',name:'Samantha',locale:'en-US',engine:'system'},{id:'Daniel',name:'Daniel',locale:'en-GB',engine:'system'}]});n.voicePacks=async()=>({packs:[{id:'kokoro',label:'Kokoro voices',version:'sherpa-onnx v2.0.4 + kokoro-int8-multi-lang-v1_0',licence:'Apache-2.0',notice:'',bytes:165566071,installed:false,installing:false,progress:0,error:null},{id:'transcribe',label:'Transcribe (speech and speakers)',version:'x',licence:'MIT, Apache-2.0, CC BY 4.0',notice:'',bytes:276700000,installed:${!sc.txMissing},installing:false,progress:0,error:null}]});})(); 0`);
      // The fixture keys the pane by surface and expert: mount another first so the next chat really mounts.
      await run(`layoutFixture.showFolderComposer(false, false, 'full', '')`);
      await sleep(200);
      await run(`layoutFixture.showFolderComposer(false, true, 'full', '')`);
      await sleep(400);
      await run(`(()=>{const s=layoutFixture.store;s.setState({computers:${js([DESK])}, computerCatalogs:{}, settings:{...s.getState().settings, experimental:{...(s.getState().settings?.experimental||{}), voice:true}, theme:${js(theme.theme)}, themePreset:${js(theme.preset)}}});})()`);
      await run(`document.documentElement.dataset.theme=${js(theme.theme)}; document.documentElement.dataset.preset=${js(theme.preset)}; 0`);
      await sleep(600);
      await still();
      await sleep(150);
      const m = await run(`(() => {
        const bar = document.querySelector('.composer-bar');
        const row = document.querySelector('[data-composer-mode-row]');
        return { mode: bar?.querySelector('[data-chat-mode-trigger]')?.getAttribute('data-chat-mode-trigger') ?? null,
          modelInBar: !!bar?.querySelector('[data-model-trigger], [data-photo-model-trigger]'),
          rowText: row ? row.innerText.replace(/\s+/g, ' ').trim() : null,
          configurations: !!row?.querySelector('[data-chat-mode-button], [data-configurations-trigger]'),
          voiceNote: !!document.querySelector('[data-voice-not-yet], [data-voice-task-not-yet]'),
          voiceOverHint: document.querySelector('[data-voiceover-hint]')?.textContent ?? null, voiceOverSummary: document.querySelector('[data-voiceover-summary]')?.textContent ?? null, voiceOverMisfits: document.querySelectorAll('[data-voiceover-misfits] li').length, voiceOverSaves: [...document.querySelectorAll('[data-voiceover-save]')].map((a) => a.textContent),
          panel: !!document.querySelector('[data-configurations-panel]'),
          panelHeight: document.querySelector('[data-configurations-panel]')?.getBoundingClientRect().height ?? null,
          panelPersona: document.querySelector('[data-config-persona]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
          setupCard: !!document.querySelector('[data-photo-setup-card]'),
          chip: document.querySelector('[data-configurations-trigger]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
          chipOpen: document.querySelector('[data-configurations-trigger]')?.getAttribute('aria-expanded') ?? null,
          narration: !!document.querySelector('[data-narration] audio'), script: document.querySelector('[data-narration] summary')?.textContent ?? null,
          editRows: !!document.querySelector('[data-voice-setting="Noise reduction"]') && !!document.querySelector('[data-voice-setting="Remove ums and uhs"] [role=switch][aria-checked=true]'),
          edited: document.querySelector('[data-edited-summary]')?.textContent ?? null, editedSteps: document.querySelector('[data-edited-steps]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
          transcriptLines: document.querySelectorAll('[data-transcript-line]').length, transcriptSaves: [...document.querySelectorAll('[data-transcript-save]')].map((a) => a.textContent), txCard: !!document.querySelector('[data-pack-setup="transcribe"]'), txLanguage: !!document.querySelector('[data-transcribe-language]'), txSpeakers: !!document.querySelector('[data-voice-setting="Speakers"]'),
          sendOff: document.querySelector('[data-composer-action="send"]')?.disabled ?? !!document.querySelector('[data-voice-task-not-yet], [data-photo-setup-card]') };
      })()`);
      report.metrics[label] = m;
      const section = await run(`(()=>{const e=document.querySelector('.composer-section')||document.querySelector('.composer');const b=e.getBoundingClientRect();return {x:Math.max(0,Math.floor(b.x)),y:Math.max(0,Math.floor(b.y-8)),width:Math.ceil(Math.min(b.width+16,innerWidth)),height:Math.ceil(b.height+16)}})()`);
      section.height = Math.min(section.height, 760 - section.y);
      await shot(label, section);
      if (sc.window) {
        await run(`document.querySelectorAll('[data-narration] details').forEach((d) => { d.open = true; }); 0`);
        await sleep(300); await still();
        await shot(label + '-window', { x: 0, y: 0, width: 1000, height: 760 });
      }
      check(label + ': the mode leads the bar', m.mode);
      check(label + ': no model in the bar', !m.modelInBar);
      const modeOf = sc.name.split('-')[0];
      const opened = ['photo', 'video', 'voice'].includes(modeOf) && !sc.name.endsWith('folded') && !['voice-narration', 'voice-edited', 'voice-transcript', 'voice-overed'].includes(sc.name);
      if (sc.name === 'chat') check(label + ': Chat has no panel', !m.panel);
      if (opened) check(label + ': the panel is open inside the box', m.panel && m.chipOpen === 'true');
      if (sc.name.endsWith('folded')) check(label + ': folded, the chip summarises persona and task or model and shape', !m.panel && m.chipOpen === 'false' && /·/.test(m.chip || ''));
      if (opened && m.panel && !sc.txMissing) (PANEL_HEIGHTS[theme.name] ||= {})[sc.name] = m.panelHeight;
      if (sc.name === 'photo-setup') check(label + ': no model shows the setup card, Send off', m.setupCard && m.sendOff);
      check(label + ': Configurations in the row under it', m.configurations);
      if (sc.name === 'voice-edit') check(label + ': Edit is runnable, with the noise and pause rows and Remove ums and uhs switched on, and no setup card while Transcribe is installed', !m.voiceNote && m.panel && !m.sendOff && m.editRows && !m.txCard);
      if (sc.name === 'voice-edit-setup') check(label + ': with the speech models missing, Edit offers them under the Remove ums and uhs switch', m.panel && m.editRows && m.txCard);
      if (sc.name === 'voice-edited') check(label + ': the edited reply shows its steps and the before and after line', m.editedSteps === 'Ums and uhs removed Noise reduced Pauses shortened Loudness evened' && m.edited === '41:12 \u2192 37:40 \u00B7 7 ums and uhs removed \u00B7 -27.6 \u2192 -16 LUFS \u00B7 MP3');
      if (sc.name === 'voice-over') check(label + ': Voice over is runnable, with its hint for the typed words and its five settings', !m.voiceNote && !m.sendOff && /what the voice over is about/.test(m.voiceOverHint || ''));
      if (sc.name === 'voice-overed') check(label + ': the reply says how it was made, lists the line that did not fit and offers the SRT', m.voiceOverSummary === 'Heart (Kokoro) \u00B7 Original lowered \u00B7 Subtitles \u00B7 MP4' && m.voiceOverMisfits === 1 && m.voiceOverSaves.join() === 'Save SRT');
      if (sc.name === 'voice' || sc.name === 'voice-narration') check(label + ': Narrate has no not-yet line', !m.voiceNote);
      if (sc.name === 'voice-narration') check(label + ': the reply plays, with its script by part', m.narration && m.script === 'Script · 2 parts');
      if (sc.name === 'voice-transcribe') check(label + ': Transcribe has no not-yet line and offers speakers and language', !m.voiceNote && m.txLanguage && m.txSpeakers && !m.txCard && !m.sendOff);
      if (sc.name === 'voice-transcribe-setup') check(label + ': missing models show their setup card', m.txCard);
      if (sc.name === 'voice-transcript') check(label + ': the transcript shows 4 lines with Save TXT and Save SRT', m.transcriptLines === 4 && m.transcriptSaves.join() === 'Save TXT,Save SRT');
      if (theme.name === 'dark' && (sc.name === 'chat' || sc.name === 'voice' || sc.name === 'voice-over')) {
        if (sc.name !== 'chat') { await run(`document.querySelector('[data-config-persona]')?.click(); 0`); await sleep(400); await still(); await shot(label + '-persona-list', { x: 0, y: 0, width: 1000, height: 760 }); await run(`document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); 0`); await sleep(200); }
        // Open the mode menu, then the Configurations panel, and capture the window.
        await run(`document.querySelector('[data-chat-mode-trigger]').click(); 0`);
        await sleep(400); await still();
        await shot(label + '-mode-menu', { x: 0, y: 0, width: 1000, height: 760 });
        await run(`document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); 0`);
        await sleep(300);
        if (sc.name === 'chat') {
          await run(`document.querySelector('[data-chat-mode-button]')?.click(); 0`);
          await sleep(500); await still();
          await shot(label + '-configurations', { x: 0, y: 0, width: 1000, height: 760 });
        }
        await run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); 0`);
        await sleep(300);
      }
      await run(`(()=>{const s=document.getElementById('still-capture');if(s)s.textContent='';})()`);
    }
    for (const [theme, heights] of Object.entries(PANEL_HEIGHTS)) {
      const hs = Object.values(heights);
      report.metrics['panel-heights-' + theme] = heights;
      check(theme + ': the panel is the same height across modes and tasks', hs.length >= 6 && hs.every((h) => Math.abs(h - hs[0]) < 0.5));
    }
    report.background = { visible: win.isVisible(), focusable: win.isFocusable(), bounds: win.getBounds() };
    if (report.background.visible) throw Error('Unsafe window state');
  } catch (e) { report.errors.push(String(e.stack || e)); }
  finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    const failed = report.checks.filter(c => !c.value);
    console.log(JSON.stringify({ captures: report.captures.length, failed, errors: report.errors }, null, 2));
    win.destroy();
    app.exit(report.errors.some(e => !/^console:/.test(e)) || failed.length ? 1 : 0);
  }
});
