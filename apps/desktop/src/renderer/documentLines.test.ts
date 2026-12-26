import { describe, expect, it } from 'vitest';
import { documentBlocks } from './documentLines.js';

describe('the start of a document as blocks', () => {
  it('joins hard-wrapped paragraphs and list items, and keeps names with underscores', () => {
    expect(documentBlocks('/a.md', '---\nk: v\n---\n# Title\nThe `credential_proxy`\nis **new** and _small_.\n\n---\n\n* one\n  more\n- two\n1. three\n## Next')).toEqual([
      { kind: 'title', text: 'Title' },
      { kind: 'text', text: 'The credential_proxy is new and small.' },
      { kind: 'item', text: '• one more' },
      { kind: 'item', text: '• two' },
      { kind: 'item', text: '1. three' },
      { kind: 'heading', text: 'Next' },
    ]);
  });
  it('keeps code as written and reads a table row by row', () => {
    expect(documentBlocks('/a.md', '```sh\nif x\n  # not a heading\n```\n| A | B |\n| - | - |\n| 1 | 2 |')).toEqual([
      { kind: 'code', text: 'if x\n  # not a heading' },
      { kind: 'item', text: 'A · B' },
      { kind: 'item', text: '1 · 2' },
    ]);
  });
  it('leaves plain text alone, and stops early in a long file', () => {
    expect(documentBlocks('/a.txt', '# one\n- two')).toEqual([{ kind: 'text', text: '# one\n- two' }]);
    expect(documentBlocks('/a.md', 'para\n\n'.repeat(5000))).toHaveLength(16);
    expect(documentBlocks('/a.md', 'x'.repeat(1_000_000))[0].text).toHaveLength(600);
  });
});
