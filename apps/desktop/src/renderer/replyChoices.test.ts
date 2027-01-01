import { describe, expect, it } from 'vitest';
import { withRecommendedFixes, composeChoiceAnswer, isChoicesFence, nextUserMessage, parseChoiceAnswer, parseChoices } from './replyChoices.js';

const block = [
  'Which cleanups should I do?',
  '- [x] Remove the unused `legacyAuth` flag',
  '- Delete the old migration scripts in `db/legacy/`',
  '- [ ] Rename `fetchAll` to `listAll`',
  '  across the client',
].join('\n');

describe('parseChoices (#5403)', () => {
  it('reads the question, the items and which the reply recommends', () => {
    expect(parseChoices(block)).toEqual({
      title: 'Which cleanups should I do?',
      items: [
        { text: 'Remove the unused `legacyAuth` flag', suggested: true },
        { text: 'Delete the old migration scripts in `db/legacy/`', suggested: false },
        { text: 'Rename `fetchAll` to `listAll` across the client', suggested: false },
      ],
    });
  });

  it('takes numbered and starred lists, with no question', () => {
    expect(parseChoices('1. One\n2) Two\n* Three')).toEqual({ title: undefined, items: [{ text: 'One', suggested: false }, { text: 'Two', suggested: false }, { text: 'Three', suggested: false }] });
  });

  it('is not a list when it has no items, repeats one, has too many, or wanders off after the list', () => {
    expect(parseChoices('Just some words')).toBeNull();
    expect(parseChoices('')).toBeNull();
    expect(parseChoices('- Same\n- Same')).toBeNull();
    expect(parseChoices(Array.from({ length: 31 }, (_, i) => `- Item ${i}`).join('\n'))).toBeNull();
    expect(parseChoices('- One\nAnd then a paragraph')).toBeNull();
  });

  it('only the choices fence is choosable', () => {
    expect(isChoicesFence('choices')).toBe(true);
    expect(isChoicesFence(' Choices ')).toBe(true);
    for (const lang of ['', 'md', 'markdown', 'choice', 'todo']) expect(isChoicesFence(lang)).toBe(false);
  });
});

describe('the message a pick sends', () => {
  it('quotes each pick as the reply wrote it, numbered, then the note', () => {
    expect(composeChoiceAnswer(['Remove the unused `legacyAuth` flag', 'Rename it'], '  keep the scripts  ')).toBe(
      'Do these:\n1. Remove the unused `legacyAuth` flag\n2. Rename it\n\nNote: keep the scripts',
    );
  });

  it('says "Do this" for one pick, "None of these" for a note alone, and nothing for neither', () => {
    expect(composeChoiceAnswer(['Only this'])).toBe('Do this:\n1. Only this');
    expect(composeChoiceAnswer([], 'none of them, thanks')).toBe('None of these.\n\nNote: none of them, thanks');
    expect(composeChoiceAnswer([], '   ')).toBe('');
  });

  it('reads back as the same selection, which is what locks the block', () => {
    const choices = parseChoices(block)!;
    const sent = composeChoiceAnswer([choices.items[2].text, choices.items[0].text], 'soon');
    expect(parseChoiceAnswer(sent, choices)).toEqual({ picked: [0, 2], note: 'soon' });
    expect(parseChoiceAnswer(composeChoiceAnswer([choices.items[1].text]), choices)).toEqual({ picked: [1], note: undefined });
    expect(parseChoiceAnswer(composeChoiceAnswer([], 'skip all'), choices)).toEqual({ picked: [], note: 'skip all' });
    expect(parseChoiceAnswer(sent.replace(/\n/g, '\r\n'), choices)).toEqual({ picked: [0, 2], note: 'soon' });
  });

  it('is not an answer to this block when the person wrote their own words or named another item', () => {
    const choices = parseChoices(block)!;
    expect(parseChoiceAnswer("let's do the first two", choices)).toBeNull();
    expect(parseChoiceAnswer('Do these:\n1. Something else', choices)).toBeNull();
    expect(parseChoiceAnswer(`Do this:\n1. ${choices.items[0].text}\n\nand more words`, choices)).toBeNull();
  });
});

describe('nextUserMessage', () => {
  const messages = [
    { id: 'u1', role: 'user', content: 'Clean up' },
    { id: 'a1', role: 'assistant', content: 'Pick some' },
    { id: 't1', role: 'tool', content: '' },
    { id: 'w1', role: 'user', content: 'WAKE' },
    { id: 'u2', role: 'user', content: 'Do this:\n1. One' },
  ];

  it('is the first message the person sent after the reply, skipping a watch waking the agent', () => {
    expect(nextUserMessage(messages, 'a1', (c) => c === 'WAKE')).toBe('Do this:\n1. One');
    expect(nextUserMessage(messages, 'a1')).toBe('WAKE');
  });

  it('is null while the block is still open, or for a reply it cannot find', () => {
    expect(nextUserMessage(messages.slice(0, 3), 'a1')).toBeNull();
    expect(nextUserMessage(messages, 'gone')).toBeNull();
  });
});

it('offers multiple recommended fixes without changing ordinary lists or code', () => {
  const fixes = '### Recommended fix\n\n- **Fix A**\n- Fix B\n\nNo changes yet.';
  expect(withRecommendedFixes(fixes)).toBe('```choices\nWhich fixes should I make?\n- **Fix A**\n- Fix B\n```\n\nNo changes yet.');
  for (const plain of ['- One\n- Two', '### Recommended fixes\n- [ ] One\n- [ ] Two', '```md\n' + fixes + '\n```', '### Recommended fix\n- One']) {
    expect(withRecommendedFixes(plain)).toBe(plain);
  }
});
