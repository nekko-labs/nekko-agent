// Usage and limits page, in any interface language and window width, with
// synthetic amounts only. Hidden, non-focusable, off-screen window with its own
// profile and no network. Launched by layout-evidence-integration.cjs with
// NEKKO_LAYOUT_SANDBOX=usage-evidence-sandbox.cjs (the shared fixture).
//   NEKKO_USAGE_LANG   language code, default en (de, ja, ...)
//   NEKKO_USAGE_WIDTH  window width, default 1280
// Writes <lang>-<width>-<state>-{top,limits,bottom}.png into the output folder.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs'), path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
useProfile(app, out, { sessionData: true });
const lang = process.env.NEKKO_USAGE_LANG || 'en';
const width = Number(process.env.NEKKO_USAGE_WIDTH) || 1280;
const source = process.env.NEKKO_TEST_SOURCE || path.join(__dirname, '..', '..', '..');
// Page labels in the chosen language: the locale file of the source under test,
// so a source without the translations shows English, as the app would.
let locale = {};
try { locale = JSON.parse(fs.readFileSync(path.join(source, 'apps/desktop/src/renderer/locales', lang + '.json'), 'utf8')); } catch {}
const tr = (key) => locale[key] || key;
// JSON.stringify leaves <, >, / and U+2028/2029 raw; escape them before splicing into evaluated code.
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const base = { month: '2026-12', reportedUsd: 30, estimatedUsd: 12, unpricedRecords: 2, cacheNetUsd: 6, codeModeNetUsd: 4, codeModeNetTokens: 51000, gpuKwh: 3.2, gpuElectricityUsd: null,
  peerUsd: 8, credentials: [{ providerId: 'Work', spentUsd: 22 }, { providerId: 'Personal', spentUsd: 20 }], providers: [{ provider: 'openai', spentUsd: 42 }, { provider: 'anthropic', spentUsd: 8 }] };
const states = [
  ['populated', 0, base],
  ['limit-80', 50, { ...base, limitUsd: 50, alertPercent: 80, providers: [{ provider: 'openai', spentUsd: 42, limitUsd: 50, alertPercent: 80 }] }],
  ['limit-100', 50, { ...base, limitUsd: 50, alertPercent: 100, providers: [{ provider: 'openai', spentUsd: 50, limitUsd: 50, alertPercent: 100 }] }],
];
app.whenReady().then(async () => {
  isolate(session);
  const win = new BrowserWindow({ width, height: 920, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const run = (code) => win.webContents.executeJavaScript(code);
  const shot = async (name) => fs.writeFileSync(path.join(out, `${lang}-${width}-${name}.png`), (await win.webContents.capturePage(undefined, { stayHidden: true })).toPNG());
  const scrollTo = async (label) => { await run(`Array.from(document.querySelectorAll('h2,h3,h4')).find(h=>h.textContent===${js(label)})?.scrollIntoView({block:'start'});true`); await sleep(400); };
  const open = async (spending) => {
  await win.loadFile(path.join(out, 'index.html')); await sleep(1800);
  await run(`(()=>{const f=layoutFixture;
    Object.assign(f.settings,{language:${js(lang)},providers:[['Work','openai'],['Personal','openai'],['Claude','anthropic']].map(([label,kind])=>({label,id:label,kind,enabled:true,auth:'apikey'}))});
    f.store.setState({settings:{...f.settings}});
    window.nekko.voicePacks=async()=>({packs:[],ffmpeg:null});
    window.nekko.getUsageSummary=async()=>({daily:[],totalCost:42,spending:${js(spending)}});
    window.nekko.billingRead=async()=>({month:'2026-12',organizationUsd:3.2,endExclusiveMs:Date.UTC(2026,11,25)});
    document.querySelector('[data-testid=rail-account]').click();return true})()`); await sleep(900);
  await run(`Array.from(document.querySelectorAll('.rail-menu button')).find(x=>x.textContent.includes(${js(tr('Usage and limits'))}))?.click()`); await sleep(1400);
  };
  for (const [name, cap, spending] of states) {
    await open(spending);
    if (cap) {
      // Limit and action through the real controls.
      await run(`(async()=>{const w=()=>new Promise(r=>setTimeout(r,200));
        const el=document.querySelector('input[aria-label='+${js('"' + tr('Monthly limit') + '"')}+']');el.focus();el.value=${js(String(cap))};
        el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new FocusEvent('focusout',{bubbles:true}));await w();
        const sel=document.querySelector('select[aria-label='+${js('"' + tr('At the limit') + '"')}+']');sel.value='stopPaid';sel.dispatchEvent(new Event('change',{bubbles:true}));await w();return true})()`); await sleep(600);
    }
    console.log(name, win.getBounds(), win.isVisible(), 'overflow=' + await run('document.documentElement.scrollWidth>innerWidth'),
      'alerts=' + await run(`Array.from(document.querySelectorAll('[role=alert]')).map(x=>x.textContent).join(' | ')`));
    await scrollTo(tr('Usage and limits')); await shot(name + '-top');
    await scrollTo(tr('Monthly limits')); await shot(name + '-limits');
    await scrollTo(tr('Organization billing')); await shot(name + '-bottom');
  }
  // Behaviour, found by the translated label so it holds in every language. Any failure fails the run.
  await open(base);
  const label = (key) => js(tr(key));
  const result = await run(`(async()=>{
    const wait=()=>new Promise(r=>setTimeout(r,200)), saved=()=>layoutFixture.store.getState().settings;
    const one=(sel,l)=>document.querySelector(sel+'[aria-label='+JSON.stringify(l)+']');
    const toggle=one('button',${label('Sync spending limits')}), share=one('button',${label('Share monthly spending')});
    const field=()=>one('input',${label('Monthly limit')}), amount=field(), action=one('select',${label('At the limit')});
    if(!toggle||!share||!amount||!action) return {missing:[!toggle&&'sync',!share&&'share',!amount&&'limit',!action&&'action'].filter(Boolean)};
    const setAmount=async v=>{const amount=field();amount.focus();amount.value=v;amount.dispatchEvent(new Event('input',{bubbles:true}));amount.dispatchEvent(new FocusEvent('focusout',{bubbles:true}));await wait();return saved().monthlyBudgetUsd;};
    toggle.click();await wait();const enrolled=saved().syncSpendingLimits===true;
    const separate=share.getAttribute('aria-checked')==='false';
    share.click();await wait();const optedIn=saved().shareMonthlySpend===true;
    share.click();await wait();const optedOut=saved().shareMonthlySpend===false;
    const cap=await setAmount('50');
    const progress=document.querySelector('[role=progressbar][aria-valuenow]')?.getAttribute('aria-valuenow');
    const cleared=await setAmount('');
    action.value='stopPaid';action.dispatchEvent(new Event('change',{bubbles:true}));await wait();const chosen=saved().budgetAction;
    toggle.click();await wait();const off=saved().syncSpendingLimits!==true;
    return {enrolled,separate,optedIn,optedOut,cap,progress,cleared,chosen,off,overflow:document.documentElement.scrollWidth>innerWidth};
  })()`);
  console.log('Interaction results', JSON.stringify(result));
  const ok = result.enrolled && result.separate && result.optedIn && result.optedOut && result.cap === 50 && Number(result.progress) > 0 && result.cleared == null && result.chosen === 'stopPaid' && result.off && !result.overflow;
  if (!ok) { console.error('Usage interaction checks failed', JSON.stringify(result)); win.destroy(); app.exit(1); return; }
  win.destroy(); app.quit();
}).catch((e) => { console.error(e); app.exit(1); });
