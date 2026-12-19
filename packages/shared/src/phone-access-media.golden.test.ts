import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { phoneMediaApplyProblem, phoneMediaConfigurationsView } from './phone-access-media.js';

it('records saved configuration decisions for Rust parity', () => {
  const applies: unknown[][] = [['s1', 'warm-voice'], ['s1', 'a'], ['s_1-x', 'photo-2'], [], ['s1'], ['s1', ''], ['', 'a'], ['../s', 'a'], ['s1', 'A'], ['s1', '-a'],
    ['s1', 'a b'], ['s1', 'a/b'], ['s1', 'a'.repeat(64)], ['s1', 'a'.repeat(65)], ['s'.repeat(128), 'a'], ['s'.repeat(129), 'a'], [5, 'a'], ['s1', 5], ['s1', null],
    ['s1', 'a', {}], ['s1', 'a', 'x']];
  const settings = {
    mediaConfigurations: [
      { id: 'warm', name: ' Warm  ', mode: 'voice', params: { task: 'narrate', voiceId: 'kokoro:af_heart', speed: 1.25, style: 'warm', path: '/secret', ffmpegPath: '/x', nested: { a: 1 } } },
      { id: 'night', name: 'Night', mode: 'voice', params: { task: 'edit', denoise: true, noiseStrength: 'strong', maxPause: 0.5 } },
      { id: 'cinema', name: 'Cinema', mode: 'photo', params: { modelId: 'image/flux', width: 1344, height: 768, steps: 4, cfgScale: 4.5, seed: -1, outputPath: '/secret', videoModel: 'x' } },
      { id: 'clip', name: 'Clip', mode: 'video', params: { modelId: 'image/wan', width: 832, height: 480, steps: 30, cfgScale: 4 } },
      { id: 'dup', name: 'x'.repeat(60), mode: 'photo', params: {} },
      { id: 'Bad Id', name: 'Bad', mode: 'photo', params: {} }, { id: 'noname', name: '  ', mode: 'photo', params: {} }, { id: 'ctl', name: 'a\u0007b', mode: 'photo', params: {} },
      { id: 'odd', name: 'Odd', mode: 'song', params: {} }, { id: 'noparams', name: 'None', mode: 'video' }, { id: 'nulls', name: 'Nulls', mode: 'photo', params: { modelId: null, steps: Number.NaN, seed: 'x' } },
      null, 'x', [], { name: 'no id', mode: 'voice' },
    ],
    defaultMediaConfigurations: { voice: 'warm', photo: 'missing', video: 'clip', song: 'warm' },
  };
  const many = { mediaConfigurations: Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, mode: 'photo', params: { modelId: 'm' } })), defaultMediaConfigurations: { photo: 'p29' } };
  const views = [settings, many, {}, null, { mediaConfigurations: 'x', defaultMediaConfigurations: 'y' }, { mediaConfigurations: [], defaultMediaConfigurations: { voice: 'warm' } }, { defaultMediaConfigurations: { voice: 'warm' } }, { mediaConfigurations: [{ id: 'a', name: 'A', mode: 'video', params: {} }] }];
  const recorded = {
    applies: applies.map((input) => ({ input, problem: phoneMediaApplyProblem(input) })),
    views: views.map((input) => ({ input: JSON.parse(JSON.stringify(input)), output: phoneMediaConfigurationsView(JSON.parse(JSON.stringify(input))) })),
  };
  const path = join(__dirname, '../../../crates/nekko-remote/tests/golden/phone-media.json');
  if (process.env.UPDATE_GOLDEN) writeFileSync(path, `${JSON.stringify(recorded, null, 1)}\n`);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(JSON.parse(JSON.stringify(recorded)));
});
