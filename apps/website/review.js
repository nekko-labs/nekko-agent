import {api} from './account/session.js';
import {el} from './account/ui.js';

// Keep review data separate from the file's AES key and bind it to one revision.
export async function reviewCipher(link, revision) {
  const text = new TextEncoder();
  const raw = Uint8Array.from(atob(link.key.replace(/-/g, '+').replace(/_/g, '/')), ch => ch.charCodeAt(0));
  const base = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({name: 'HKDF', hash: 'SHA-256', salt: text.encode(link.id),
    info: text.encode('nekko-review-v1:' + revision)}, base, {name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt']);
  return {
    async seal(value, kind) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData: text.encode(kind)}, key, text.encode(JSON.stringify(value)));
      return btoa(String.fromCharCode(...iv, ...new Uint8Array(data)));
    },
    async read(value, kind) {
      const bytes = Uint8Array.from(atob(value), ch => ch.charCodeAt(0));
      const data = await crypto.subtle.decrypt({name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: text.encode(kind)}, key, bytes.slice(12));
      return JSON.parse(new TextDecoder().decode(data));
    },
  };
}

const unit = x => Math.min(1, Math.max(0, x));
const valid = a => Array.isArray(a) && a.length === 2 && a.every(n => Number.isFinite(n) && unit(n) === n);
const percent = x => x * 100 + '%';

// The sandbox may suggest a bounding box for one explicit click. Never accept
// text, markup, identities, links or unsolicited commands from a shared page.
function bounds(frame, point) {
  const fallback = [point, [Math.min(.08, 1 - point[0]), Math.min(.05, 1 - point[1])]];
  if (!frame) return Promise.resolve(fallback);
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const finish = box => { clearTimeout(timer); channel.port1.close(); resolve(box); };
    const timer = setTimeout(() => finish(fallback), 300);
    channel.port1.onmessage = ({data}) => {
      if (Array.isArray(data) && data.length === 2 && data.every(valid)) finish(data);
    };
    frame.contentWindow.postMessage({reviewPoint: point}, '*', [channel.port2]);
  });
}

export async function startReview(view, link, revision) {
  const cipher = await reviewCipher(link, revision);
  const layer = el('div', null, view);
  layer.className = 'review-layer';
  const ink = el('div', null, layer);
  const pointers = el('div', null, layer);
  const tools = el('div', null, view);
  tools.className = 'review-tools';
  const status = el('span', null, tools);
  status.setAttribute('role', 'status');
  let mode, stroke, preview, cursor, lastMove, after = 0, sending = false;
  const select = value => {
    mode = value;
    layer.classList.toggle('marking', value !== 'View');
    for (const btn of tools.querySelectorAll('button')) btn.setAttribute('aria-pressed', String(btn.textContent === value));
  };
  for (const name of ['View', 'Point', 'Highlight', 'Draw', 'Comment']) {
    const btn = el('button', name, tools);
    btn.onclick = () => select(name);
  }
  // The page itself comes first: its buttons, links and scrolling work until someone picks a tool.
  select('View');
  const place = (parent, cls, point) => {
    const node = el('span', null, parent);
    node.className = cls;
    node.style.left = percent(point[0]); node.style.top = percent(point[1]);
    return node;
  };
  const line = points => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 1000 1000'); svg.setAttribute('preserveAspectRatio', 'none');
    const path = document.createElementNS(svg.namespaceURI, 'polyline');
    path.setAttribute('points', points.map(([x,y]) => x * 1000 + ',' + y * 1000).join(' '));
    path.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(path); ink.append(svg);
    return svg;
  };
  const draw = (mark, author) => {
    if (!valid(mark?.point)) return;
    if (mark.kind === 'Draw' && Array.isArray(mark.points) && mark.points.every(valid)) {
      const svg = line(mark.points); svg.setAttribute('aria-label', author);
      el('span', author, place(ink, 'review-by', mark.point));
    } else if (mark.kind === 'Highlight' && valid(mark.size)) {
      const node = place(ink, 'review-highlight', mark.point);
      node.style.width = percent(mark.size[0]); node.style.height = percent(mark.size[1]);
      el('span', author, node);
    } else if (mark.kind === 'Comment' && typeof mark.text === 'string') {
      const node = place(ink, 'review-note', mark.point);
      el('b', author, node); el('span', mark.text.slice(0, 500), node);
      if (mark.point[0] > .5) node.classList.add('align-end');
    }
  };
  const sync = async mark => {
    if (sending || !layer.isConnected) return false;
    sending = true;
    try {
      const payload = {revision, after};
      if (mark) payload.sealed = await cipher.seal(mark, 'mark');
      if (mode !== 'View' && cursor && Date.now() - lastMove < 3000) payload.cursor = await cipher.seal(cursor, 'cursor');
      const data = await api('/v1/s/' + link.id + '/review', 'POST', payload);
      status.textContent = '';
      for (const item of data.marks) {
        after = item.id;
        try { draw(await cipher.read(item.sealed, 'mark'), item.author); } catch { /* skip a damaged mark */ }
      }
      const next = document.createDocumentFragment();
      for (const item of data.cursors) {
        try {
          const p = await cipher.read(item.cursor, 'cursor');
          if (valid(p)) el('span', item.author, place(next, 'review-pointer', p));
        } catch { /* discard invalid pointers */ }
      }
      pointers.replaceChildren(next);
      return true;
    } catch (err) {
      pointers.replaceChildren();
      if ([401, 403, 404, 409, 410].includes(err.status)) {
        layer.remove(); tools.textContent = 'Review ended. Reload to check access.';
      } else status.textContent = mark ? 'Not saved. Try again.' : 'Reconnecting…';
      return false;
    } finally { sending = false; }
  };
  // Serialize submissions with the poll so two replies never advance the same page twice.
  let queue = Promise.resolve();
  const post = mark => { queue = queue.then(() => sync(mark)); return queue; };
  const poll = async () => {
    if (!layer.isConnected) return;
    if (!document.hidden && !sending) await post();
    setTimeout(poll, 400);
  };
  void poll();
  const point = e => {
    const rect = layer.getBoundingClientRect();
    return [unit((e.clientX - rect.left) / rect.width), unit((e.clientY - rect.top) / rect.height)];
  };
  layer.onpointermove = e => {
    cursor = point(e); lastMove = Date.now();
    if (!stroke || stroke.length >= 150) return;
    stroke.push(cursor.map(n => +n.toFixed(4)));
    preview?.remove(); preview = line(stroke);
  };
  layer.onpointerdown = e => {
    if (mode !== 'Draw' || !e.isPrimary) return;
    layer.setPointerCapture(e.pointerId); stroke = [point(e)];
  };
  layer.onpointercancel = () => { stroke = null; preview?.remove(); };
  layer.onpointerup = async e => {
    if (!e.isPrimary || e.button !== 0) return;
    const p = point(e);
    if (stroke) {
      const points = stroke; stroke = null; preview?.remove();
      if (points.length > 1) await post({kind: 'Draw', point: points[0], points});
    } else if (mode === 'Highlight') {
      const [start, size] = await bounds(view.querySelector('iframe'), p);
      await post({kind: 'Highlight', point: start, size});
    } else if (mode === 'Comment' && !view.querySelector('.review-compose')) {
      const form = el('form', null, view); form.className = 'review-compose';
      const input = el('input', null, form); input.placeholder = 'Add a comment'; input.maxLength = 500; input.required = true;
      input.setAttribute('aria-label', 'Comment');
      const submit = el('button', 'Post', form);
      const cancel = el('button', 'Cancel', form); cancel.type = 'button'; cancel.onclick = () => form.remove();
      form.onsubmit = async event => {
        event.preventDefault(); if (!input.value.trim() || submit.disabled) return;
        submit.disabled = true;
        if (await post({kind: 'Comment', point: p, text: input.value.trim()})) form.remove();
        submit.disabled = false;
      };
      input.focus();
    }
  };
}
