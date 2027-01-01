// nekkoagent.com/open#path=<file>: the link Copy link gives an unshared file.
// The page hands a safe absolute path to the app and turns anything else away.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const src = readFileSync(new URL('../apps/website/open.js', import.meta.url), 'utf8');
const window = {};
runInNewContext(src, { window, URLSearchParams, encodeURIComponent, setTimeout, clearTimeout });
const { pathFrom, appLink, run } = window.NekkoOpen;

const enc = (p) => '#path=' + encodeURIComponent(p);

test('reads the absolute path the app put in the fragment', () => {
  for (const p of ['/Users/me/nekko-designs/a b.html', 'C:\\Users\\me\\Café #1 & more.html', '\\\\nas\\share\\a.html']) {
    assert.equal(pathFrom(enc(p)), p);
  }
});

test('turns away relative, climbing and odd paths', () => {
  for (const h of ['', '#', '#path=', enc('a.html'), enc('/a/../b.html'), enc('//evil/a.html'), enc('/a\0b'), enc('/' + 'a'.repeat(5000))]) {
    assert.equal(pathFrom(h), null, h);
  }
});

test('builds the same Library link the app parses', () => {
  assert.equal(appLink('/Users/me/a b.html'), 'nekko-agent://library/open?path=%2FUsers%2Fme%2Fa%20b.html');
});

/** A page as open.js sees it: its elements, the window's and document's listeners, and a clock we drive. */
const page = (hash) => {
  const els = {};
  const on = (o) => Object.assign(o, {
    listeners: {},
    addEventListener(t, f) { (this.listeners[t] ??= []).push(f); },
    removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] ?? []).filter((g) => g !== f); },
    fire(t, e = { preventDefault() {} }) { for (const f of [...(this.listeners[t] ?? [])]) f(e); },
  });
  const el = (k) => (els[k] ??= on({ textContent: '', innerHTML: '', hidden: false, attrs: {}, setAttribute(n, v) { this.attrs[n] = v; }, classList: { set: new Set(), add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); } }, querySelector: () => ({}) }));
  const document = on({ visibilityState: 'visible', querySelector: (q) => el(q) });
  const win = on({ location: { hash, href: 'https://nekkoagent.com/open' + hash }, document });
  return { win, els, state: () => els['[data-open-page]'].attrs['data-open-state'] };
};
const ticks = () => new Promise((r) => setTimeout(r, 40));

test('checks the link, then opens the app and leaves the button pointing at it', async () => {
  const { win, els, state } = page(enc('/Users/me/a.html'));
  window.NekkoOpen.pace.step = 0;
  window.NekkoOpen.pace.appWait = 60_000;
  const went = [];
  const link = run(win, (u) => went.push(u));
  assert.equal(state(), 'checking');
  assert.equal(els['[data-open-app]'].attrs.href, link);
  await ticks();
  assert.deepEqual(went, [link]);
  assert.equal(state(), 'opening');
  win.fire('blur');
  assert.equal(state(), 'opened');
  assert.equal(els['[data-open-title]'].textContent, 'Sent to Nekko Agent');
});

test('says it did not open when no app answers, and the button tries again', async () => {
  const { win, els, state } = page(enc('/Users/me/a.html'));
  window.NekkoOpen.pace.step = 0;
  window.NekkoOpen.pace.appWait = 0;
  const went = [];
  run(win, (u) => went.push(u));
  await ticks();
  assert.equal(state(), 'not-opened');
  win.fire('blur');
  assert.equal(state(), 'not-opened');
  window.NekkoOpen.pace.appWait = 60_000;
  els['[data-open-app]'].fire('click');
  assert.equal(went.length, 2);
  assert.equal(state(), 'opening');
  win.fire('blur');
});

test('says so when the link is incomplete, and opens nothing', async () => {
  const { win, els } = page('#path=a.html');
  window.NekkoOpen.pace.step = 0;
  assert.equal(run(win, () => assert.fail('opened')), null);
  await ticks();
  assert.equal(win.location.href, 'https://nekkoagent.com/open#path=a.html');
  assert.equal(els['[data-open-app]'].hidden, true);
  assert.match(els['[data-open-title]'].textContent, /incomplete/);
});
