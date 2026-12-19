import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { phoneMediaApplyProblem, phoneMediaConfigurationsView, phoneMediaDeleteProblem, phoneMediaSaveProblem, phoneMediaSetDefaultProblem } from './phone-access-media.js';

it('records saved configuration decisions for Rust parity', () => {
  const applies: unknown[][] = [['s1', 'warm-voice'], ['s1', 'a'], ['s_1-x', 'photo-2'], [], ['s1'], ['s1', ''], ['', 'a'], ['../s', 'a'], ['s1', 'A'], ['s1', '-a'],
    ['s1', 'a b'], ['s1', 'a/b'], ['s1', 'a'.repeat(64)], ['s1', 'a'.repeat(65)], ['s'.repeat(128), 'a'], ['s'.repeat(129), 'a'], [5, 'a'], ['s1', 5], ['s1', null],
    ['s1', 'a', {}], ['s1', 'a', 'x']];
  const saves: unknown[][] = [['s1', 'voice', 'Warm'], ['s1', 'photo', 'Cinema 16:9'], ['s_1-x', 'video', 'x'.repeat(40)], ['s1', 'voice', 'x'.repeat(41)], ['s1', 'voice', ' Padded '],
    ['s1', 'voice', ''], ['s1', 'voice', '   '], ['s1', 'voice', '\t'], ['s1', 'voice', 'a\nb'], ['s1', 'voice', 'a\u0007b'], ['s1', 'voice', 'a\u007fb'], ['s1', 'voice', 'a\u0085b'],
    ['s1', 'voice', 'a\u2028b'], ['s1', 'voice', 'a\u2029b'], ['s1', 'voice', 'Zoë, 声'], ['s1', 'voice', '\u{1F600}'.repeat(20)], ['s1', 'voice', '\u{1F600}'.repeat(21)],
    [], ['s1'], ['s1', 'voice'], ['', 'voice', 'A'], ['../s', 'voice', 'A'], ['s'.repeat(129), 'voice', 'A'], [5, 'voice', 'A'], ['s1', 'song', 'A'], ['s1', 'Voice', 'A'], ['s1', null, 'A'],
    ['s1', 'voice', 5], ['s1', 'voice', null], ['s1', 'voice', 'A', 'extra'], ['s1', 'voice', 'A', { params: { speed: 2 } }]];
  const defaults: unknown[][] = [['voice', 'warm'], ['photo', 'cinema-2'], ['video', null], ['voice', 'a'.repeat(64)], ['voice', 'a'.repeat(65)], ['voice', ''], ['voice', 'Warm'],
    ['voice', '-a'], ['voice', 5], ['song', 'warm'], ['Voice', 'warm'], [], ['voice'], [null, 'warm'], ['voice', 'warm', 'x'], ['voice', null, null]];
  const deletes: unknown[][] = [['warm'], ['a'], ['photo-2'], ['a'.repeat(64)], ['a'.repeat(65)], [''], ['Warm'], ['a b'], ['a/b'], [null], [5], [], ['warm', 'x']];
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
    saves: saves.map((input) => ({ input, problem: phoneMediaSaveProblem(input) })),
    defaults: defaults.map((input) => ({ input, problem: phoneMediaSetDefaultProblem(input) })),
    deletes: deletes.map((input) => ({ input, problem: phoneMediaDeleteProblem(input) })),
    applies: applies.map((input) => ({ input, problem: phoneMediaApplyProblem(input) })),
    views: views.map((input) => ({ input: JSON.parse(JSON.stringify(input)), output: phoneMediaConfigurationsView(JSON.parse(JSON.stringify(input))) })),
  };
  const path = join(__dirname, '../../../crates/nekko-remote/tests/golden/phone-media.json');
  if (process.env.UPDATE_GOLDEN) writeFileSync(path, `${JSON.stringify(recorded, null, 1)}\n`);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(JSON.parse(JSON.stringify(recorded)));
});
