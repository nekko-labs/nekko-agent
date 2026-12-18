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

  it('applies one with an unsigned chat write, and never saves, stars or deletes one', () => {
    expect(phoneChannelClass('mediaConfigurations:apply')).toBe('agent');
    expect(screenPhoneCall('mediaConfigurations:apply', ['s_1', 'warm']).callArgs).toEqual(['s_1', 'warm']);
    for (const bad of [[], ['s_1'], ['../s', 'warm'], ['s_1', 'Warm'], ['s_1', 'a', 'b'], ['s_1', { id: 'warm' }]]) {
      expect(() => screenPhoneCall('mediaConfigurations:apply', bad), JSON.stringify(bad)).toThrow();
    }
    for (const patch of [{ mediaConfigurations: [] }, { defaultMediaConfigurations: { voice: 'warm' } }]) {
      expect(() => screenPhoneCall('settings:update', [patch]), JSON.stringify(patch)).toThrow();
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
