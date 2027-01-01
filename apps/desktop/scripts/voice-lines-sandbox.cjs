// Redo per line of a voice over (versions, Redo all) and the default star on saved configurations
// (spec/chat/chat-modes-and-configurations.md). Real ChatPane via the layout fixture; synthetic bridge only.
// Hidden, off-screen, non-focusable.
//   NEKKO_LAYOUT_SANDBOX=voice-lines-sandbox.cjs NEKKO_TEST_LABEL=voice-lines node apps/desktop/scripts/layout-evidence-integration.cjs
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Use layout-evidence-integration.cjs');
app.commandLine.appendSwitch('force-device-scale-factor', '2');
useProfile(app, out, { sessionData: true });
const js = (v) => JSON.stringify(v).replace(/[<>/]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const report = { checks: [], captures: [], metrics: {}, errors: [] };
const DESK = { id: 'desk', name: 'Desktop', color: 1, icon: 'desktop', state: 'online', route: 'lan', read: true, change: true };
const wav = (() => { const n = 11025, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(22050, 24); b.writeUInt32LE(44100, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); return 'data:audio/wav;base64,' + b.toString('base64'); })();
const v = (n, text, speed, voiceId) => ({ n, text, speed, voiceId, engine: 'kokoro', src: wav, mime: 'audio/wav', at: n });
const VOICEOVER = [
  { id: 'u1', role: 'user', content: 'Voice over demo.mp4', createdAt: 1766000000000 },
  { id: 'a1', role: 'assistant', content: '', createdAt: 1766000004000, audio: [{ src: wav, mime: 'audio/wav', name: 'demo (voice over).mp4' }],
    voiceOver: { task: 'voiceover', source: 'demo.mp4', sourcePath: '/Users/me/demo.mp4', engine: 'kokoro', voiceId: 'kokoro:af_heart', words: 'mine', from: 'typed', timing: 'continuous', original: 'lower', subtitles: true, speed: 1, format: 'mp4', video: true, encoder: null, seconds: 20, targetLufs: -14, afterLufs: -14, didNotFit: [], files: [], path: null, ms: 9000, lines: [
      { start: 0, end: 5.2, text: 'Welcome to the Models page.', tempo: 1, version: 1, versions: [v(1, 'Welcome to the Models page.', 1, 'kokoro:af_heart')] },
      { start: 5.5, end: 11, text: 'Everything here can answer, draw or speak.', tempo: 1, version: 2, versions: [v(1, 'Everything that can answer lives here.', 1, 'kokoro:af_heart'), v(2, 'Everything here can answer, draw or speak.', 0.9, 'kokoro:bf_emma')] },
      { start: 11.3, end: 16, text: 'Pick one and it is ready.', tempo: 1, version: 1, versions: [v(1, 'Pick one and it is ready.', 1, 'kokoro:af_heart')] },
    ] } },
];
const NARRATION = [
  { id: 'u1', role: 'user', content: '# Welcome\nThis guide sets up Nekko Agent.\n\n# Install\nDownload the app and open it.\n\n# Done\nThat is all.', createdAt: 1766000000000 },
  { id: 'a1', role: 'assistant', content: '', createdAt: 1766000004000, audio: [{ src: wav, mime: 'audio/wav', name: 'narration.wav' }],
    spoken: { task: 'narrate', engine: 'kokoro', voiceId: 'kokoro:af_heart', speed: 1, format: 'wav', askedFormat: 'wav', ms: 3400, parts: [
      { title: 'Welcome', text: 'Welcome. This guide sets up Nekko Agent.', start: 0, version: 1, versions: [v(1, 'Welcome. This guide sets up Nekko Agent.', 1, 'kokoro:af_heart')] },
      { title: 'Install', text: 'Install. Download the app and open it, it takes a minute.', start: 4.1, version: 2, versions: [v(1, 'Install. Download the app and open it.', 1, 'kokoro:af_heart'), v(2, 'Install. Download the app and open it, it takes a minute.', 0.9, 'kokoro:bf_emma')] },
      { title: 'Done', text: 'Done. That is all.', start: 9.6, version: 1, versions: [v(1, 'Done. That is all.', 1, 'kokoro:af_heart')] },
    ] } },
];
const DEFAULTS = { voice: 'warm-read' };
const CONFIGS = [
  { id: 'warm-read', name: 'Warm read', mode: 'voice', params: { task: 'narrate', voiceId: 'Samantha', speed: 0.9, style: 'warm', format: 'mp3', skipCode: true, pauseAtHeadings: true } },
  { id: 'podcast-tidy', name: 'Podcast tidy', mode: 'voice', params: { task: 'edit', loudness: 'podcast' } },
  { id: 'banner', name: 'Banner', mode: 'photo', params: { modelId: 'flux2-klein-4b', width: 1024, height: 576, steps: 4, cfgScale: 1, seed: -1 } },
  { id: 'phone-clip', name: 'Phone clip', mode: 'video', params: { modelId: 'wan22-ti2v-5b', width: 576, height: 1024 } },
];
const SEEDS = {
  voice: "r.chatType = 'voice'; r.configurationsOpen = true; r.voiceParams = { task: 'narrate', voiceId: 'Samantha', speed: 0.9, style: 'warm' };",
  photo: "r.chatType = 'image'; r.configurationsOpen = true; r.imageParams = { modelId: 'flux2-klein-4b', width: 1024, height: 576, steps: 4, cfgScale: 1, seed: -1 };",
  video: "r.chatType = 'video'; r.configurationsOpen = true; r.imageParams = { modelId: 'wan22-ti2v-5b', width: 576, height: 1024, steps: 30, cfgScale: 5, seed: -1 };",
};
const NAMES = { voice: 'Warm read', photo: 'Banner', video: 'Phone clip' };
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
  const type = (selector, text) => run(`(()=>{const el=document.querySelector(${js(selector)});const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(el,${js(text)});el.dispatchEvent(new Event('input',{bubbles:true}));})(); 0`);
  const box = async () => {
    const s = await run(`(()=>{const e=document.querySelector('.composer-section')||document.querySelector('.composer');const b=e.getBoundingClientRect();return {x:Math.max(0,Math.floor(b.x)),y:Math.max(0,Math.floor(b.y-8)),width:Math.ceil(Math.min(b.width+16,innerWidth)),height:Math.ceil(b.height+16)}})()`);
    s.height = Math.min(s.height, 760 - s.y);
    return s;
  };
  const mount = async (theme, seed, extra = '') => {
    win.setContentSize(1000, 760);
    await run(`layoutFixture.composerSeed = (r) => { ${seed} r.mode = 'agent'; }; 0`);
    await run(`(()=>{const n=window.nekko;n.engineModels=async()=>[{id:'flux2-klein-4b',name:'FLUX.2 klein 4B',modality:'image',sizeBytes:4.1e9},{id:'wan22-ti2v-5b',name:'Wan 2.2 TI2V 5B',modality:'image',sizeBytes:5.2e9}];n.engineStatus=async()=>({diffusionInstall:{binPath:'/x/sd-server'}});n.engineImageCompanions=async(id)=>({ready:true,label:id,files:[],missingBytes:0,defaults:{steps:4,cfgScale:1},capabilities:id==='wan22-ti2v-5b'?['video']:['create','edit']});n.voiceSystemVoices=async()=>({engine:'kokoro',kokoro:true,voices:[{id:'kokoro:af_heart',name:'Heart',locale:'en-US',engine:'kokoro'},{id:'kokoro:bf_emma',name:'Emma',locale:'en-GB',engine:'kokoro'},{id:'Samantha',name:'Samantha',locale:'en-US',engine:'system'}]});n.voicePacks=async()=>({packs:[{id:'kokoro',label:'Kokoro voices',version:'x',licence:'Apache-2.0',notice:'',bytes:1,installed:true,installing:false,progress:0,error:null}]});n.updateSettings=async(p)=>{const s=layoutFixture.store;s.setState({settings:{...s.getState().settings,...p}});return s.getState().settings;};})(); 0`);
    await run(`layoutFixture.showFolderComposer(false, false, 'full', '')`);
    await sleep(200);
    await run(`layoutFixture.showFolderComposer(false, true, 'full', '')`);
    await sleep(400);
    await run(`(()=>{const s=layoutFixture.store;s.setState({computers:${js([DESK])}, computerCatalogs:{}, refreshSettings: async()=>{}, settings:{...s.getState().settings, mediaConfigurations: ${js(extra ? CONFIGS : [])}, defaultMediaConfigurations: ${js(extra === 'default' ? DEFAULTS : {})}, experimental:{...(s.getState().settings?.experimental||{}), voice:true}, theme:${js(theme.theme)}, themePreset:${js(theme.preset)}}});})()`);
    await run(`document.documentElement.dataset.theme=${js(theme.theme)}; document.documentElement.dataset.preset=${js(theme.preset)}; 0`);
    await sleep(600);
    await still();
    await sleep(150);
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    await run(`(()=>{const h=document.documentElement;const off=()=>h.removeAttribute('data-app-inactive');off();new MutationObserver(off).observe(h,{attributes:true,attributeFilter:['data-app-inactive']})})()`);
    for (const k of ['image', 'video']) await run(`localStorage.setItem(${js('nekko.media-intro.' + k + '.v1')}, 'seen'); 0`);
    await run(`localStorage.setItem('nekko.pieces', JSON.stringify({ mode: 'show', context: 'show', computers: 'show' })); 0`);
    await sleep(600);
    for (const theme of THEMES) {
      await mount(theme, `r.chatType = 'voice'; r.configurationsOpen = false; r.voiceParams = { task: 'voiceover' }; r.messages = ${js(VOICEOVER)};`);
      await run(`document.querySelectorAll('[data-narration] details').forEach((d) => { d.open = true; }); 0`);
      await sleep(300); await still();
      const lines = await run(`({ redo: document.querySelectorAll('[data-part-redo-open]').length, versions: document.querySelectorAll('[data-part-version]').length, all: document.querySelectorAll('[data-redo-all="line"]').length, selected: document.querySelector('[data-part-version]')?.selectedOptions[0]?.textContent ?? null })`);
      report.metrics['lines-' + theme.name] = lines;
      check(theme.name + ': Redo on all three lines, the switch on the line with two, and Redo all lines', lines.redo === 3 && lines.versions === 1 && lines.all === 1 && /^v2 /.test(lines.selected || ''));
      await shot(`line-versions-${theme.name}`, { x: 0, y: 0, width: 1000, height: 760 });
      await run(`document.querySelectorAll('[data-part-redo-open]')[1].click(); 0`);
      await sleep(400); await still();
      check(theme.name + ': the redo form opens under the line with its words, speed and voice', await run(`!!document.querySelector('[data-part-redo-form] textarea') && !!document.querySelector('[data-part-redo-voice]')`));
      await shot(`line-redo-form-${theme.name}`, { x: 0, y: 0, width: 1000, height: 760 });
      await run(`document.querySelector('[data-redo-all-open]').click(); 0`);
      await sleep(400); await still();
      check(theme.name + ': Redo all opens a voice and speed form', await run(`!!document.querySelector('[data-redo-all-form]') && !!document.querySelector('[data-redo-all-voice]')`));
      await shot(`line-redo-all-${theme.name}`, { x: 0, y: 0, width: 1000, height: 760 });
      // The default star: the starred row is marked, and a click moves or clears it.
      await mount(theme, SEEDS.voice, 'default');
      await run(`document.querySelector('[data-saved-configurations-trigger]').click(); 0`);
      await sleep(400); await still();
      const on = await run(`[...document.querySelectorAll('[data-config-default]')].map((b) => [b.dataset.configDefault, b.getAttribute('aria-pressed')])`);
      report.metrics['star-' + theme.name] = on;
      check(theme.name + ': Warm read is the starred default, Podcast tidy is not', JSON.stringify(on) === JSON.stringify([['warm-read', 'true'], ['podcast-tidy', 'false']]));
      await shot(`default-star-${theme.name}`, { x: 0, y: 0, width: 1000, height: 760 });
      await run(`document.querySelector('[data-config-default="podcast-tidy"]').click(); 0`);
      await sleep(400); await still();
      const moved = await run(`[...document.querySelectorAll('[data-config-default]')].map((b) => [b.dataset.configDefault, b.getAttribute('aria-pressed')])`);
      check(theme.name + ': starring another moves the star (one default per mode)', JSON.stringify(moved) === JSON.stringify([['warm-read', 'false'], ['podcast-tidy', 'true']]));
      await run(`document.querySelector('[data-config-default="podcast-tidy"]').click(); 0`);
      await sleep(400); await still();
      const cleared = await run(`[...document.querySelectorAll('[data-config-default]')].map((b) => b.getAttribute('aria-pressed'))`);
      check(theme.name + ': starring it again clears the default', cleared.every((x) => x === 'false'));
      await run(`document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); 0`);
      await sleep(200);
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
