// nekkoagent.com/open#path=<file>: the link Copy link gives an unshared file.
// The page hands a safe absolute path to the app and turns anything else away.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const src = readFileSync(new URL('../apps/website/open.js', import.meta.url), 'utf8');
const window = {};
runInNewContext(src, { window, URLSearchParams, encodeURIComponent });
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

const page = (hash) => {
  const els = {};
  const el = (k) => (els[k] ??= { textContent: '', hidden: false, attrs: {}, setAttribute(n, v) { this.attrs[n] = v; } });
  const win = { location: { hash, href: 'https://nekkoagent.com/open' + hash }, document: { querySelector: (s) => el(s) } };
  return { win, els };
};

test('opens the app at once and leaves the button pointing at it', () => {
  const { win, els } = page(enc('/Users/me/a.html'));
  const link = run(win);
  assert.equal(win.location.href, link);
  assert.equal(els['[data-open-app]'].attrs.href, link);
});

test('says so when the link is incomplete, and opens nothing', () => {
  const { win, els } = page('#path=a.html');
  assert.equal(run(win), null);
  assert.equal(win.location.href, 'https://nekkoagent.com/open#path=a.html');
  assert.equal(els['[data-open-app]'].hidden, true);
  assert.match(els['[data-open-title]'].textContent, /incomplete/);
});
