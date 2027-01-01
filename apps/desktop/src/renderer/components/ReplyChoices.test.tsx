// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from './Markdown.js';
import { ReplyChoicesChat, ReplyChoicesMessage, type ReplyChoicesChatValue } from './ReplyChoices.js';

vi.mock('../store.js', () => {
  const state = () => ({ openBrowserPane: vi.fn(), hypergate: null });
  return { useStore: Object.assign((pick: (s: unknown) => unknown) => pick(state()), { getState: state }) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const reply = [
  'I found three cleanups:',
  '',
  '```choices',
  '- Remove the unused `legacyAuth` flag',
  '- [x] Delete the old migration scripts',
  '- Rename `fetchAll` to `listAll`',
  '```',
].join('\n');

const messages = [
  { id: 'u1', role: 'user', content: 'Tidy up' },
  { id: 'a1', role: 'assistant', content: reply },
];

let root: Root | undefined;
let host: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = undefined; });

function mount(chat: ReplyChoicesChatValue | null, messageId: string | null = 'a1', text = reply) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const node = (value: ReplyChoicesChatValue | null) => (
    <ReplyChoicesChat.Provider value={value}><ReplyChoicesMessage.Provider value={messageId}><Markdown text={text} /></ReplyChoicesMessage.Provider></ReplyChoicesChat.Provider>
  );
  act(() => root!.render(node(chat)));
  return { rerender: (value: ReplyChoicesChatValue | null) => act(() => root!.render(node(value))) };
}

const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const boxes = () => [...host.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
const click = (el: Element | null) => act(() => { (el as HTMLElement).click(); });
const type = (el: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});

describe('a reply\'s choices block (#5403)', () => {
  it('draws checkboxes, with the recommended one ticked and inline code kept', () => {
    mount({ messages, send: vi.fn() });
    expect(q('[data-reply-choices="open"]')).not.toBeNull();
    expect(boxes().map((b) => b.checked)).toEqual([false, true, false]);
    expect(host.querySelectorAll('[data-reply-choice] code')).toHaveLength(3);
    expect(host.textContent).not.toContain('```');
  });

  it('sends the picks and the note as readable text, then locks', () => {
    const send = vi.fn();
    mount({ messages, send });
    click(boxes()[0]);
    click(boxes()[1]);
    click(boxes()[2]);
    expect(host.textContent).toContain('2 of 3');
    type(q<HTMLInputElement>('[data-reply-choices-note-field]')!, 'after the release');
    click(q('[data-reply-choices-send]'));
    expect(send).toHaveBeenCalledWith('Do these:\n1. Remove the unused `legacyAuth` flag\n2. Rename `fetchAll` to `listAll`\n\nNote: after the release', { action: 'mixed', detail: 'chars_1_20' });
    // Locked at once, before the message is in the transcript.
    expect(q('[data-reply-choices="sent"]')).not.toBeNull();
    expect(boxes()).toHaveLength(0);
    expect([...host.querySelectorAll('[data-reply-choice-picked]')].map((e) => e.getAttribute('data-reply-choice-picked'))).toEqual(['true', 'false', 'true']);
    expect(q('[data-reply-choices-note]')?.textContent).toBe('Note: after the release');
  });

  it('cannot send with nothing ticked and no note', () => {
    const send = vi.fn();
    mount({ messages, send });
    click(boxes()[1]);
    expect(q<HTMLButtonElement>('[data-reply-choices-send]')!.disabled).toBe(true);
    click(q('[data-reply-choices-send]'));
    expect(send).not.toHaveBeenCalled();
  });

  it('locks from the next message in the chat, showing what it picked', () => {
    const answered = [...messages, { id: 'u2', role: 'user', content: 'Do this:\n1. Rename `fetchAll` to `listAll`' }];
    mount({ messages: answered, send: vi.fn() });
    expect(q('[data-reply-choices="sent"]')).not.toBeNull();
    expect([...host.querySelectorAll('[data-reply-choice-picked]')].map((e) => e.getAttribute('data-reply-choice-picked'))).toEqual(['false', 'false', 'true']);
  });

  it('locks with nothing picked when the person answered in their own words', () => {
    mount({ messages: [...messages, { id: 'u2', role: 'user', content: 'Just the first one please' }], send: vi.fn() });
    expect(q('[data-reply-choices="sent"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-reply-choice-picked="true"]')).toHaveLength(0);
  });

  it('follows the transcript when the sent message arrives', () => {
    const send = vi.fn();
    const view = mount({ messages, send });
    click(boxes()[0]);
    view.rerender({ messages: [...messages, { id: 'u2', role: 'user', content: 'Do these:\n1. Remove the unused `legacyAuth` flag\n2. Delete the old migration scripts' }], send });
    expect([...host.querySelectorAll('[data-reply-choice-picked]')].map((e) => e.getAttribute('data-reply-choice-picked'))).toEqual(['true', 'true', 'false']);
  });

  it('is a plain list where nothing can be sent: a read-only chat, a live turn or your own message', () => {
    mount({ messages });
    expect(q('[data-reply-choices="static"]')).not.toBeNull();
    expect(boxes()).toHaveLength(0);
    act(() => root!.unmount()); host.remove();
    mount({ messages, send: vi.fn() }, null);
    expect(q('[data-reply-choices="static"]')).not.toBeNull();
    expect(q('[data-reply-choices-send]')).toBeNull();
  });
});

describe('where a choices block stays code', () => {
  const html = (text: string, doc = false) => renderToStaticMarkup(<Markdown text={text} doc={doc} />);

  it('ordinary task lists stay plain', () => {
    const out = html('- [ ] one\n- [x] two');
    expect(out).not.toContain('data-reply-choices');
    expect(out).not.toContain('type="checkbox"');
    expect(out).toContain('☐');
  });

  it('while the fence is still being written, in a document, or when it is not a list', () => {
    expect(html('```choices\n- One\n- Two')).not.toContain('data-reply-choices');
    expect(html('```choices\n- One\n```', true)).not.toContain('data-reply-choices');
    expect(html('```choices\nno list here\n```')).not.toContain('data-reply-choices');
    expect(html('```choices\n- One\n```')).toContain('data-reply-choices="static"');
  });
});
