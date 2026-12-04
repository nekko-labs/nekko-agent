import { describe, expect, it } from 'vitest';
import { callFromPhone, phoneChannelClass, PhoneAccessError } from './phone-access.js';
import { PHONE_VIEWS } from './phone-views.js';

/** A chat's suggested next message, for the phone composer's placeholder (#4027). */
describe('phone chat:suggest', () => {
  const host = (result: unknown) => {
    const calls: Array<[string, unknown[]]> = [];
    const dispatch = (channel: string, args: unknown[]) => {
      calls.push([channel, args]);
      return result;
    };
    return { calls, dispatch };
  };

  it('is a chat read', () => {
    expect(phoneChannelClass('chat:suggest')).toBe('read');
  });

  it('asks for one chat only, and sends text only', async () => {
    const { dispatch, calls } = host({ next: 'Run the tests', options: ['Run the tests', '  ', 7, 'Open the PR', 'a', 'b', 'c'], model: 'secret', usage: { tokens: 9 } });
    expect(await callFromPhone(dispatch, 'chat:suggest', ['s1', { extra: true }])).toEqual({ next: 'Run the tests', options: ['Run the tests', 'Open the PR', 'a', 'b'] });
    expect(calls).toEqual([['chat:suggest', ['s1']]]);
  });

  it('cuts long text and shows nothing for an empty or odd reply', async () => {
    const long = 'x'.repeat(PHONE_VIEWS.textChars + 50);
    expect(await callFromPhone(host({ next: long, options: [] }).dispatch, 'chat:suggest', ['s1'])).toEqual({ next: 'x'.repeat(PHONE_VIEWS.textChars), options: [] });
    expect(await callFromPhone(host({ next: '   ' }).dispatch, 'chat:suggest', ['s1'])).toEqual({ next: null, options: [] });
    expect(await callFromPhone(host(null).dispatch, 'chat:suggest', ['s1'])).toBeNull();
  });

  it('refuses a missing chat id', async () => {
    await expect(callFromPhone(host(null).dispatch, 'chat:suggest', [''])).rejects.toThrow(PhoneAccessError);
    await expect(callFromPhone(host(null).dispatch, 'chat:suggest', [])).rejects.toThrow(PhoneAccessError);
  });
});
