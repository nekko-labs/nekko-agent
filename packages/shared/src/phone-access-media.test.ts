import { describe, expect, it } from 'vitest';
import { phoneChannelClass, redactPhoneResult, screenPhoneCall } from './phone-access.js';

describe('phones and saved Voice, Photo and Video configurations', () => {
  const settings = {
    mediaConfigurations: [
      { id: 'warm', name: 'Warm', mode: 'voice', params: { task: 'narrate', speed: 1.25, path: '/secret' } },
      { id: 'cinema', name: 'Cinema', mode: 'photo', params: { modelId: 'image/flux', width: 1344, height: 768, cfgScale: 4.5 } },
    ],
    defaultMediaConfigurations: { photo: 'cinema' },
    providers: [{ apiKey: 'sk-secret' }],
  };

  it('reads them in settings:get, starred one included, without anything else of the settings', () => {
    const view = redactPhoneResult('settings:get', settings) as Record<string, unknown>;
    expect(view.mediaConfigurations).toEqual([
      { id: 'warm', name: 'Warm', mode: 'voice', params: { task: 'narrate', speed: 1.25 } },
      { id: 'cinema', name: 'Cinema', mode: 'photo', params: { modelId: 'image/flux', width: 1344, height: 768, cfgScale: 4.5 } },
    ]);
    expect(view.defaultMediaConfigurations).toEqual({ photo: 'cinema' });
    expect(JSON.stringify(view)).not.toMatch(/sk-secret|secret"/);
  });

  it('applies one with an unsigned chat write, and never writes the list through settings:update', () => {
    expect(phoneChannelClass('mediaConfigurations:apply')).toBe('agent');
    expect(screenPhoneCall('mediaConfigurations:apply', ['s_1', 'warm']).callArgs).toEqual(['s_1', 'warm']);
    for (const bad of [[], ['s_1'], ['../s', 'warm'], ['s_1', 'Warm'], ['s_1', 'a', 'b'], ['s_1', { id: 'warm' }]]) {
      expect(() => screenPhoneCall('mediaConfigurations:apply', bad), JSON.stringify(bad)).toThrow();
    }
    for (const patch of [{ mediaConfigurations: [] }, { defaultMediaConfigurations: { voice: 'warm' } }]) {
      expect(() => screenPhoneCall('settings:update', [patch]), JSON.stringify(patch)).toThrow();
    }
  });

  it('saves, stars and deletes with signed Change calls that carry no settings', () => {
    for (const c of ['mediaConfigurations:save', 'mediaConfigurations:setDefault', 'mediaConfigurations:delete']) {
      expect(phoneChannelClass(c), c).toBe('change');
    }
    expect(() => screenPhoneCall('mediaConfigurations:save', ['s_1', 'voice', 'Warm reading'])).not.toThrow();
    expect(() => screenPhoneCall('mediaConfigurations:save', ['s_1', 'photo', 'x'.repeat(40)])).not.toThrow();
    for (const bad of [[], ['s_1'], ['s_1', 'voice'], ['../s', 'voice', 'A'], ['s_1', 'song', 'A'], ['s_1', 'voice', ''], ['s_1', 'voice', '   '],
      ['s_1', 'voice', 'x'.repeat(41)], ['s_1', 'voice', 'a\nb'], ['s_1', 'voice', 'a\u0007b'], ['s_1', 'voice', 'a\u2028b'], ['s_1', 'voice', 5],
      ['s_1', 'voice', 'A', 'extra'], ['s_1', 'voice', 'A', { params: { speed: 2 } }]]) {
      expect(() => screenPhoneCall('mediaConfigurations:save', bad), JSON.stringify(bad)).toThrow();
    }
    expect(() => screenPhoneCall('mediaConfigurations:setDefault', ['voice', 'warm'])).not.toThrow();
    expect(() => screenPhoneCall('mediaConfigurations:setDefault', ['video', null])).not.toThrow();
    for (const bad of [[], ['voice'], ['voice', ''], ['song', 'warm'], ['voice', 'Warm'], ['voice', 5], ['voice', 'warm', 'x']]) {
      expect(() => screenPhoneCall('mediaConfigurations:setDefault', bad), JSON.stringify(bad)).toThrow();
    }
    expect(() => screenPhoneCall('mediaConfigurations:delete', ['warm'])).not.toThrow();
    for (const bad of [[], [''], ['A b'], [null], ['warm', 'x']]) {
      expect(() => screenPhoneCall('mediaConfigurations:delete', bad), JSON.stringify(bad)).toThrow();
    }
  });

  it('answers a write with the list as settings:get shows it', () => {
    for (const c of ['mediaConfigurations:save', 'mediaConfigurations:setDefault', 'mediaConfigurations:delete']) {
      const read = redactPhoneResult('settings:get', settings) as Record<string, unknown>;
      expect(redactPhoneResult(c, settings), c).toEqual({ mediaConfigurations: read.mediaConfigurations, defaultMediaConfigurations: { photo: 'cinema' } });
      expect(redactPhoneResult(c, null), c).toEqual({ mediaConfigurations: [], defaultMediaConfigurations: {} });
    }
  });

  it('keeps the panel folded or open per chat', () => {
    expect(() => screenPhoneCall('session:setOptions', ['s', { configurationsOpen: false }])).not.toThrow();
    expect(() => screenPhoneCall('session:setOptions', ['s', { configurationsOpen: 'no' }])).toThrow();
  });

  it('shows the answer as a chat', () => {
    const out = redactPhoneResult('mediaConfigurations:apply', { id: 's_1', messages: [{ id: 'm', role: 'user', content: 'hi' }], imageParams: { width: 1344 } }) as Record<string, unknown>;
    expect(out.imageParams).toEqual({ width: 1344 });
  });
});
