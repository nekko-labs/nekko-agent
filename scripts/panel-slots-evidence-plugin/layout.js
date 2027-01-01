// A sample custom layout for the #4336 evidence: the Agents page as this plugin draws it,
// through the port it is handed, then layout.ready.
const $ = (id) => document.getElementById(id);
const pending = new Map();
let port = null;
let n = 0;
const call = (method, params) => new Promise((resolve) => { const id = ++n; pending.set(id, resolve); port.postMessage({ id, method, params }); });
const apply = (theme) => { if (!theme) return; for (const [k, v] of Object.entries(theme.vars || {})) document.documentElement.style.setProperty(k, v); document.documentElement.dataset.mode = theme.mode; };
const li = (text, cls) => Object.assign(document.createElement('li'), { textContent: text, className: cls || '' });
addEventListener('message', async (e) => {
  if (!e.data || e.data.type !== 'nekko-bridge' || port) return;
  port = e.ports[0];
  apply(e.data.theme);
  port.onmessage = (ev) => { const m = ev.data; if (m.type === 'theme') return apply(m.theme); pending.get(m.id)?.(m); pending.delete(m.id); };
  const chats = (await call('chats.list')).result || [];
  $('list').replaceChildren(...chats.map((c) => li(c.title)));
  if (chats[0]) {
    $('title').textContent = chats[0].title;
    const said = (await call('chats.messages', { id: chats[0].id })).result || [];
    $('said').replaceChildren(...said.map((m) => li(m.text, m.role)));
  }
  const hw = await call('hardware.read');
  if (hw.result?.system) { const s = hw.result.system; $('cpu').textContent = `${Math.round(s.cpuPct)}%`; $('mem').textContent = `${Math.round(s.memUsedMB / 1024)} of ${Math.round(s.memTotalMB / 1024)} GB`; }
  await call('layout.ready');
  document.body.dataset.done = '1';
});
