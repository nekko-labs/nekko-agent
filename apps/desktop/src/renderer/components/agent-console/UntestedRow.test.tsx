import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ReplyChoicesChat, ReplyChoicesMessage } from '../ReplyChoices.js';
import { UntestedRow } from './UntestedRow.js';

const draw = (messages: { id: string; role: string; content: string }[], send?: (t: string) => void) => renderToStaticMarkup(
  <ReplyChoicesChat.Provider value={{ messages, send }}>
    <ReplyChoicesMessage.Provider value="a"><UntestedRow untested="ios" /></ReplyChoicesMessage.Provider>
  </ReplyChoicesChat.Provider>,
);
const reply = { id: 'a', role: 'assistant', content: 'Moved the button.' };

describe('Screen changed, not tested on a device', () => {
  it('offers Test it on the last reply only, where the person can write', () => {
    expect(draw([reply], vi.fn())).toContain('>Test it<');
    expect(draw([reply])).toContain('not tested on a device');
    expect(draw([reply])).not.toContain('Test it');
    expect(draw([reply, { id: 'u', role: 'user', content: 'thanks' }], vi.fn())).not.toContain('Test it');
  });
  it('is absent on every other reply', () => {
    expect(renderToStaticMarkup(<UntestedRow />)).toBe('');
  });
});
