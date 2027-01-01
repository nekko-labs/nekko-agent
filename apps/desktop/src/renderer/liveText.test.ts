import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import android from '../../../../scripts/fixtures/live-text-android.json';
import ios from '../../../../scripts/fixtures/live-text-ios.json';
import vectors from '../../../../scripts/fixtures/live-text-vectors.json';

// The phones have their own Yjs-compatible text (#5721, #5722). Their tests read what Yjs made (scripts/live-text-vectors.mjs);
// this reads what they made with the Yjs the app uses, so neither side can drift from the other.
const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'base64url'));
const apply = (updates: string[]) => {
  const doc = new Y.Doc();
  for (const u of updates) Y.applyUpdate(doc, bytes(u));
  return doc;
};
const textOf = (doc: Y.Doc) => doc.getText('text').toString();

describe('the text phones type in', () => {
  it.each([['Android', android], ['iPhone', ios]])('reads the same in Yjs from %s, in whatever order edits arrive', (_, phone) => {
    expect(phone.runs).toHaveLength(40);
    for (const run of phone.runs) {
      const doc = apply(run.updates);
      expect(textOf(doc)).toBe(run.text);
      expect(textOf(apply([...run.updates].reverse()))).toBe(run.text);
      expect(textOf(apply([run.whole]))).toBe(run.text);
      expect(Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(bytes(run.place)), doc)?.index).toBe(run.at);
    }
  });
  it('is held to updates this Yjs still reads', () => {
    for (const run of vectors.runs) expect(textOf(apply(run.updates))).toBe(run.text);
  });
});
