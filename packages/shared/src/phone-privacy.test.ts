import { describe, expect, it } from 'vitest';
import { callFromPhone, phoneChannelClass, PhoneAccessError, PHONE_PRIVACY_PREVIEW } from './phone-access.js';

/** Privacy Shield's marks in a phone's draft (decision 0137, #2600). */
describe('privacy:preview from a phone', () => {
  const preview = {
    enabled: true,
    reach: 'cloud',
    draft: 'mail [PII_EMAIL_1]',
    findings: [
      { kind: 'email', value: 'jane@acme.com', token: '[PII_EMAIL_1]', count: 1, inDraft: true, inChat: false },
      { kind: 'phone', value: '+1 555 0100', token: '[PII_PHONE_1]', count: 2, inDraft: false, inChat: true },
    ],
    allowed: [{ kind: 'email', value: 'me@home.example' }],
    disabledKinds: ['ip'],
    terms: ['Project Falcon'],
    kinds: ['email', 'phone', 'ip'],
  };
  const host = (result: unknown) => {
    const calls: Array<[string, unknown[]]> = [];
    const dispatch = (channel: string, args: unknown[]) => {
      calls.push([channel, args]);
      return result;
    };
    return { calls, dispatch };
  };

  it('is a read', () => {
    expect(phoneChannelClass('privacy:preview')).toBe('read');
  });

  it("sends back only the shield's state and the draft's own findings", async () => {
    const { dispatch, calls } = host(preview);
    expect(await callFromPhone(dispatch, 'privacy:preview', ['s1', 'mail jane@acme.com', 'extra'])).toEqual({
      enabled: true,
      reach: 'cloud',
      findings: [{ kind: 'email', value: 'jane@acme.com', token: '[PII_EMAIL_1]' }],
    });
    expect(calls).toEqual([['privacy:preview', ['s1', 'mail jane@acme.com']]]);
  });

  it('refuses a missing chat, a draft that is not text and one over the limit', async () => {
    const { dispatch, calls } = host(preview);
    for (const args of [['', 'x'], [null, 'x'], ['s1', 42], ['s1'], ['s1', 'x'.repeat(PHONE_PRIVACY_PREVIEW.draftChars + 1)]]) {
      await expect(callFromPhone(dispatch, 'privacy:preview', args)).rejects.toThrow(PhoneAccessError);
    }
    expect(calls).toEqual([]);
    expect(await callFromPhone(dispatch, 'privacy:preview', ['s1', 'x'.repeat(PHONE_PRIVACY_PREVIEW.draftChars)])).toBeTruthy();
  });
});
