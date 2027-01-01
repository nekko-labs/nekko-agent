/*
 * A shared text file while people edit it together (#2751): the page shows the words, carets and
 * names as they come, and never writes. The room is Nekko Cloud's, which can't read any of it; the
 * key stays in this page (docs/library-live-protocol.md). The client is packages/shared's, bundled
 * into /live-share.js by scripts/build-live-share.mjs.
 */
import {api} from './account/session.js';
import {el} from './account/ui.js';

// Built with the site, so the tests run without it.
const CLIENT = '/live-share.js';
const COLOURS = ['#1f6f8e', '#7d4a9e', '#2a7a4b', '#8a5f0a', '#2b7d77', '#b23a4a'];

/** The text with everyone's carets and selections in their places, as nodes: only ever text. */
export function drawn(doc, text, cursors, people) {
  const colour = (p) => COLOURS[Math.max(0, people.indexOf(p.person)) % COLOURS.length];
  const cuts = new Set([0, text.length]);
  const at = (n) => Math.max(0, Math.min(text.length, n));
  for (const c of cursors) { cuts.add(at(c.anchor)); cuts.add(at(c.head)); }
  const stops = [...cuts].sort((a, b) => a - b);
  const out = doc.createDocumentFragment();
  stops.forEach((from, i) => {
    for (const c of cursors) if (at(c.head) === from) {
      const caret = doc.createElement('span');
      caret.className = 'live-caret';
      caret.style.setProperty('--who', colour(c.peer));
      const name = doc.createElement('span');
      name.textContent = c.peer.name;
      // Redrawn with every change, so the fade counts from when this person last moved.
      name.style.animationDelay = Math.min(0, c.at - Date.now()) + 'ms';
      caret.append(name);
      out.append(caret);
    }
    const to = stops[i + 1];
    if (to === undefined) return;
    const picked = cursors.find((c) => Math.min(at(c.anchor), at(c.head)) <= from && Math.max(at(c.anchor), at(c.head)) >= to);
    if (!picked) return out.append(text.slice(from, to));
    const mark = doc.createElement('mark');
    mark.style.setProperty('--who', colour(picked.peer));
    mark.textContent = text.slice(from, to);
    out.append(mark);
  });
  return out;
}

/** Watches the file live in `pre`. Quietly does nothing when that isn't possible: the saved version is already showing. */
export async function startLive(view, pre, link, file, client = () => import(/* @vite-ignore */ CLIENT)) {
  const {LiveRefused, LiveShare} = await client();
  const doc = view.ownerDocument;
  const saved = new TextDecoder().decode(file.bytes).replace(/\r\n/g, '\n');
  // Read out on request, not letter by letter.
  pre.setAttribute('aria-live', 'off');
  const chip = el('div', null, view);
  chip.className = 'live-chip';
  chip.hidden = true;
  chip.setAttribute('role', 'status');
  chip.title = 'You can read it here. Editing together is in Nekko Agent.';
  let queued = false;
  const paint = () => {
    queued = false;
    const names = [...new Set(room.peers.filter((p) => p.id !== room.me && p.role === 'editor').map((p) => p.name))];
    const state = room.status === 'live' && names.length ? 'Live with ' + (names.length > 2 ? names.slice(0, 2).join(', ') + ' and ' + (names.length - 2) + ' more' : names.join(' and ')) : room.status === 'offline' ? 'Reconnecting' : '';
    chip.hidden = !state;
    // Only when it changes, so it is announced once.
    if (chip.textContent !== state) chip.textContent = state;
    if (room.status !== 'live' && room.status !== 'offline') return;
    pre.replaceChildren(drawn(doc, room.text, room.cursors, [...new Set(room.peers.map((p) => p.person))].sort()));
    file.bytes = new TextEncoder().encode(room.text);
  };
  const room = new LiveShare({
    share: link.id, key: link.key, text: saved, base: saved,
    async connect(resume) {
      if (!view.isConnected) throw new LiveRefused(404);
      try { return await api('/v1/s/' + link.id + '/live', 'POST', {view: true, ...(resume ? {resume} : {})}); }
      catch (e) { throw e.status ? new LiveRefused(e.status) : e; }
    },
    on() {
      if (!view.isConnected) return void room.leave();
      if (!queued) { queued = true; requestAnimationFrame(paint); }
    },
  });
  return room;
}
