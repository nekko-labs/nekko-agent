// A status bar item (#4976): says how many builds run, and one more after each click.
let port = null, running = 3, id = 0;
const say = () => port.postMessage({ id: ++id, method: 'status.set', params: { text: `${running} builds running` } });
addEventListener('message', (e) => {
  if (port || e.data?.type !== 'nekko-bridge') return;
  port = e.ports[0];
  port.onmessage = (m) => { if (m.data.type === 'click') { running += 1; say(); } };
  say();
});
