// Voice over's Subtitles choice (off, file, in the video, burned in) in the Configurations panel, and the
// reply that says burned in or why a burn became a soft track (spec/chat/chat-modes-and-configurations.md).
// Real ChatPane via the layout fixture; synthetic bridge only. Hidden, off-screen, non-focusable.
//   NEKKO_LAYOUT_SANDBOX=voice-burnin-sandbox.cjs NEKKO_TEST_LABEL=voice-burnin node apps/desktop/scripts/layout-evidence-integration.cjs
// The before shots: NEKKO_TEST_SOURCE=<a checkout of main> NEKKO_TEST_LABEL=voice-burnin-before.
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
const meta = (over) => ({ task: 'voiceover', source: 'models-demo.mp4', engine: 'kokoro', voiceId: 'kokoro:af_heart', words: 'mine', from: 'typed', timing: 'continuous', original: 'lower', subtitles: true, speed: 1, format: 'mp4', video: true, encoder: null, seconds: 48, targetLufs: -14, afterLufs: -14, lines: [{ start: 0, end: 4, text: 'This is Models.', tempo: 1 }], didNotFit: [], files: [{ format: 'srt', name: 'models-demo (voice over).srt', mime: 'application/x-subrip', src: 'data:application/x-subrip;base64,AA==' }], path: null, ms: 9000, ...over });
const reply = (id, over) => ({ id, role: 'assistant', content: '', createdAt: 1766000004000, audio: [{ src: 'data:video/mp4;base64,AA==', mime: 'video/mp4', name: 'models-demo (voice over).mp4' }], voiceOver: meta(over) });
const BURNED = [reply('a1', { subtitleMode: 'burned', subtitleNote: null, encoder: 'h264_videotoolbox' })];
const SOFT = [reply('a2', { subtitleMode: 'soft', subtitleNote: 'This ffmpeg cannot draw subtitles into a picture (no libass), so they are a track in the video and a .srt file instead. Pick a fuller ffmpeg in Settings > Voice downloads.' })];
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
    await run(`(()=>{const s=layoutFixture.store;s.setState({computers:${js([DESK])}, computerCatalogs:{}, refreshSettings: async()=>{}, settings:{...s.getState().settings, mediaConfigurations: ${js(extra ? CONFIGS : [])}, experimental:{...(s.getState().settings?.experimental||{}), voice:true}, theme:${js(theme.theme)}, themePreset:${js(theme.preset)}}});})()`);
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
      await mount(theme, `r.chatType = 'voice'; r.configurationsOpen = true; r.voiceParams = { task: 'voiceover', voiceId: 'kokoro:af_heart', subtitles: 'burned' };`);
      check(theme.name + ': the Subtitles row is there', await run(`!!document.querySelector('[data-voice-setting="Subtitles"]')`));
      report.metrics['row-' + theme.name] = await run(`document.querySelector('[data-voice-setting="Subtitles"]')?.innerText ?? null`);
      await shot(`panel-${theme.name}`, await box());
      for (const [name, messages] of [['burned', BURNED], ['fallback', SOFT]]) {
        await mount(theme, `r.chatType = 'voice'; r.configurationsOpen = false; r.voiceParams = { task: 'voiceover' }; r.messages = ${js(messages)};`);
        report.metrics[name + '-' + theme.name] = await run(`document.querySelector('[data-voiceover]')?.innerText ?? null`);
        await shot(`reply-${name}-${theme.name}`, { x: 0, y: 0, width: 1000, height: 760 });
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
