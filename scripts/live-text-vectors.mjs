#!/usr/bin/env node
/**
 * Writes scripts/fixtures/live-text-vectors.json: three people typing, deleting, undoing and hearing of each other late
 * in one Yjs text, as the updates Yjs made, so an app with its own Yjs-compatible text can be held to where Yjs ends up
 * (#5722, docs/library-live-protocol.md). Positions count UTF-16 units. Run it after moving to another Yjs.
 */
import { writeFileSync } from 'node:fs';
import * as Y from 'yjs';

let seed = 5722;
const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
const WORDS = ['a', 'b', 'Kyoto', '\n', '- [ ] ', '🐈', '計画', ' the end', 'x'];
const b64 = (u) => Buffer.from(u).toString('base64url');

const runs = [];
for (let r = 0; r < 60; r++) {
  const log = [];
  const docs = [1, 2, 3].map((n) => {
    const doc = new Y.Doc();
    // Small, middling and the largest: ids are varints, and their order decides who comes first.
    doc.clientID = [n, 1000 * n + rnd(1000), 4294967295 - n * rnd(1000) - n][r % 3];
    const undo = new Y.UndoManager(doc.getText('text'), { trackedOrigins: new Set([doc]), captureTimeout: 0 });
    doc.on('update', (u, origin) => { if (origin !== 'room') log.push(u); });
    return { doc, undo, heard: 0 };
  });
  const whole = (s, i) => i > 0 && i < s.length && s.charCodeAt(i) >= 0xdc00 && s.charCodeAt(i) < 0xe000 ? i - 1 : i;
  for (let step = 0; step < 12 + rnd(30); step++) {
    const d = docs[rnd(3)], text = d.doc.getText('text'), now = text.toString();
    const what = rnd(10);
    if (what < 5) d.doc.transact(() => {
      const at = whole(now, rnd(now.length + 1)), to = whole(now, Math.min(now.length, at + (rnd(3) ? 0 : rnd(6))));
      if (to > at) text.delete(at, to - at);
      text.insert(at, WORDS[rnd(WORDS.length)]);
    }, d.doc);
    else if (what < 6) d.undo.undo();
    else if (what < 7) d.undo.redo();
    // Hears some of what the others sent, in order.
    else for (const to = d.heard + rnd(log.length - d.heard + 1); d.heard < to; d.heard++) Y.applyUpdate(d.doc, log[d.heard], 'room');
  }
  for (const d of docs) for (const u of log) Y.applyUpdate(d.doc, u, 'room');
  const [a, b, c] = docs.map((d) => d.doc.getText('text').toString());
  if (a !== b || b !== c) throw new Error('Yjs did not converge');
  const text = docs[0].doc.getText('text');
  const places = Array.from({ length: 4 }, () => rnd(a.length + 1)).map((at) => ({ at, place: b64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, at))) }));
  runs.push({ updates: log.map(b64), text: a, whole: b64(Y.encodeStateAsUpdate(docs[0].doc)), places });
}

const out = { about: `Written by scripts/live-text-vectors.mjs with Yjs 13. Apply each run's updates in any order: the text is the same.`, runs };
writeFileSync(process.argv[2] ?? new URL('./fixtures/live-text-vectors.json', import.meta.url), `${JSON.stringify(out)}\n`);
console.log(`${runs.length} runs, ${runs.reduce((n, r) => n + r.updates.length, 0)} updates`);
