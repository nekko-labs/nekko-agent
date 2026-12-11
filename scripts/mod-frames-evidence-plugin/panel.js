// A sample plugin page for the #4333 evidence: talks to Nekko only through the port it is handed.
const $ = (id) => document.getElementById(id);
const pending = new Map();
let port = null;
let n = 0;
const call = (method, params) => new Promise((resolve) => { const id = ++n; pending.set(id, resolve); port.postMessage({ id, method, params }); });
const apply = (theme) => { if (!theme) return; for (const [k, v] of Object.entries(theme.vars || {})) document.documentElement.style.setProperty(k, v); document.documentElement.dataset.mode = theme.mode; };
document.addEventListener('securitypolicyviolation', (e) => { if (e.violatedDirective.startsWith('connect-src')) $('net').textContent = 'Blocked by the plugin’s content policy'; });
addEventListener('message', async (e) => {
  if (!e.data || e.data.type !== 'nekko-bridge' || port) return;
  port = e.ports[0];
  apply(e.data.theme);
  port.onmessage = (ev) => { const m = ev.data; if (m.type === 'theme') return apply(m.theme); pending.get(m.id)?.(m); pending.delete(m.id); };
  $('bridge').innerHTML = '<span class="ok">Connected</span>';
  const hw = await call('hardware.read');
  if (hw.result?.system) { const s = hw.result.system; $('cpu').textContent = `${Math.round(s.cpuPct)}% of ${s.cpuCores} cores`; $('mem').textContent = `${Math.round(s.memUsedMB / 1024)} of ${Math.round(s.memTotalMB / 1024)} GB`; }
  const chats = await call('chats.list');
  $('chats').textContent = chats.result ? `${chats.result.length} chats` : chats.error.message;
  const usage = await call('usage.read');
  $('usage').textContent = usage.error ? `Refused: ${usage.error.message}` : 'read';
  try { await fetch('https://example.com/'); $('net').textContent = 'Reached example.com'; } catch { if ($('net').textContent === '-') $('net').textContent = 'Blocked'; }
  document.body.dataset.done = '1';
});
