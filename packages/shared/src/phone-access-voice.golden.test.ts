import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { phoneVoiceFetchProblem, phoneVoiceRedoProblem, phoneVoiceFetchView, phoneVoiceMessage, phoneVoiceOptionsView, phoneVoiceParamsProblem, phoneVoiceRequestProblem } from './phone-access-voice.js';

it('records voice boundary decisions for Rust parity', () => {
  const base = { sessionId: 's_voice', task: 'narrate', prompt: 'Hello there', params: { speed: 1.25, style: 'warm', format: 'm4a', voiceId: 'kokoro:af_heart' } };
  const requests: unknown[] = [base, null, [], {}, { ...base, extra: true }, { ...base, path: '/Users/me/a.mp4' },
    { ...base, sessionId: '../secret' }, { ...base, sessionId: '' }, { ...base, task: 'dance' }, { ...base, task: undefined },
    { ...base, prompt: '' }, { ...base, prompt: ' \n' }, { ...base, prompt: undefined }, { ...base, prompt: 5 },
    { ...base, prompt: 'a'.repeat(40001) }, { ...base, prompt: 'a'.repeat(40000) }, 
    { sessionId: 's_voice', task: 'edit' }, { ...base, params: {} }, { ...base, params: null }, { ...base, params: { task: 'narrate' } }, { ...base, params: { task: 'edit' } },
    { ...base, params: { path: '/x' } }, { ...base, params: { ffmpegPath: '/usr/bin/ffmpeg' } },
    { ...base, task: 'voiceover', prompt: undefined, params: { script: 'write', originalSound: 'lower', subtitles: true } },
    { ...base, task: 'edit', prompt: undefined, params: { denoise: true, noiseStrength: 'strong', maxPause: 2, loudness: 'video' } },
    { ...base, task: 'convert', prompt: undefined, params: { voiceId: 'v_abc123', keepPitch: true } },
    { ...base, task: 'transcribe', prompt: undefined, params: { speakers: true, speakerCount: 3, transcribeLanguage: 'de', transcriptFiles: 'srt' } },
    { ...base, task: 'transcribe', prompt: undefined, params: { transcribeLanguage: 'pt-BR' } },
    { ...base, task: 'transcribe', prompt: undefined, params: { transcribeLanguage: '../x' } },
    { ...base, prompt: undefined, attachment: 'notes.md' }, { ...base, prompt: '', attachment: 'notes.txt' }, { ...base, attachment: 'notes.MD' },
    { ...base, prompt: undefined, attachment: 'talk.m4a' }, { ...base, prompt: undefined, attachment: 'notes' }, { ...base, prompt: undefined, attachment: '.md' },
    { ...base, task: 'edit', prompt: undefined, attachment: 'talk.m4a' }, { ...base, task: 'convert', prompt: undefined, attachment: 'a b (1).mp4' },
    { ...base, task: 'edit', attachment: '../talk.m4a' }, { ...base, task: 'edit', attachment: 'a/b.m4a' }, { ...base, task: 'edit', attachment: 'a\\b.m4a' },
    { ...base, task: 'edit', attachment: '/etc/passwd' }, { ...base, task: 'edit', attachment: '..' }, { ...base, task: 'edit', attachment: '.' },
    { ...base, task: 'edit', attachment: '' }, { ...base, task: 'edit', attachment: ' a.m4a' }, { ...base, task: 'edit', attachment: 'a\u0000.m4a' },
    { ...base, task: 'edit', attachment: 5 }, { ...base, task: 'edit', attachment: null }, { ...base, task: 'edit', attachment: `${'a'.repeat(252)}.mp4` },
    { ...base, task: 'edit', attachment: `${'a'.repeat(253)}.mp4` }, { ...base, prompt: 'Hi', attachment: 'notes.md' }, { ...base, prompt: 'Hi', attachment: 'talk.m4a' }];
  const params: unknown[] = [{}, null, [], 'x', { voiceId: '../x' }, { voiceId: '-v' }, { voiceId: ' Samantha' }, { voiceId: 'Samantha' },
    { voiceId: 'Eddy (English (US))' }, { voiceId: 'a/b' }, { voiceId: 'a\\b' }, { voiceId: 'x'.repeat(101) }, { voiceId: 7 }, { voiceId: '..' },
    { speed: 0.5 }, { speed: 2 }, { speed: 0.49 }, { speed: 2.01 }, { speed: '1' }, { speed: null }, { maxPause: 0.25 }, { maxPause: 5 }, { maxPause: 0 },
    { speakerCount: 0 }, { speakerCount: 1 }, { speakerCount: 2 }, { speakerCount: 6 }, { speakerCount: 7 }, { speakerCount: 2.5 },
    { style: 'loud' }, { format: 'flac' }, { script: 'mine' }, { originalSound: 'keep' }, { loudness: 'none' }, { noiseStrength: 'extreme' },
    { transcriptFiles: 'both' }, { skipCode: 'yes' }, { highPass: true }, { task: 'convert' }, { task: 'x' }, { unknown: 1 },
    { runsLong: 'ask' }, { runsLong: 'speed' }, { runsLong: 'trim' }, { runsLong: 'over' }, { runsLong: 'stretch' }, { runsLong: true },
    { voiceLanguage: 'auto' }, { voiceLanguage: 'ja' }, { voiceLanguage: 'pt-BR' }, { voiceLanguage: 'JA' }, { voiceLanguage: '../x' }, { voiceLanguage: 5 },
    { script: 'translate', voiceLanguage: 'de', transcribeLanguage: 'en', runsLong: 'trim' }];
  const options = { voices: [{ id: 'kokoro:af_heart', name: 'Heart', locale: 'en-US', engine: 'kokoro', sample: 'Warm', path: '/secret' },
    { id: 'Samantha', name: 'Samantha', locale: 'en_US' }, { id: '../bad', name: 'bad' }, { id: '-flag', name: 'bad' }],
  madeVoices: [{ id: 'v_1', name: 'Mum', consent: { statement: 'x' }, path: '/secret' }, { id: '/etc', name: 'bad' }],
  ready: { kokoro: true, convert: 'yes', ffmpeg: true, enabled: true, packs: ['kokoro'] }, consent: [{ statement: 's' }] };
  const fetches: unknown[][] = [['s1', 'm1', 'audio', 0, 0], ['s1', 'm1', 'saved', 0, 3145728], ['s1', 'm1', 'transcript', 1, 0],
    ['s1', 'm1', 'voiceOver', 0, 0], ['s1', 'm1', 'path', 0, 0], ['s1', 'm1', 'audio', -1, 0], ['s1', 'm1', 'audio', 32, 0], ['s1', 'm1', 'audio', 0, -1],
    ['s1', 'm1', 'audio', 0, 200000001], ['s1', 'm1', 'audio', 0.5, 0], ['../x', 'm1', 'audio', 0, 0], ['s1', '', 'audio', 0, 0], ['s1', 'm1', 'audio', 0], ['s1', 'm1', 'audio', 0, 0, 1]];
  const views: unknown[] = [{ name: 'a.m4a', mime: 'audio/mp4', total: 10, offset: 0, chunk: 'AAAA', done: true, path: '/secret' },
    { chunk: 'AA AA', total: 1, offset: 0 }, { chunk: 'AAAA', total: 1.5, offset: 0 }, null, { chunk: 'A'.repeat(4194305), total: 1, offset: 0 }];
  const redo: [string, unknown[]][] = [
    ['chat:voiceOverFit', [{ sessionId: 's1', messageId: 'm1', fix: 'trim' }]], ['chat:voiceOverFit', [{ sessionId: 's1', messageId: 'm1', fix: 'speed', lines: [0, 3] }]],
    ['chat:voiceOverFit', [{ sessionId: 's1', messageId: 'm1', fix: 'over', lines: [1999] }]], ['chat:voiceOverFit', [{ sessionId: 's1', messageId: 'm1' }]],
    ['chat:voiceOverFit', [{ sessionId: 's1', messageId: 'm1', fix: 'stretch' }]], ['chat:voiceOverFit', [{ sessionId: 's1', messageId: 'm1', fix: 'trim', lines: [] }]],
    ['chat:voiceOverFit', [{ sessionId: 's1', messageId: 'm1', fix: 'trim', lines: [1, 1] }]], ['chat:voiceOverFit', [{ sessionId: 's1', messageId: 'm1', fix: 'trim', lines: [-1] }]],
    ['chat:voiceOverFit', [{ sessionId: 's1', messageId: 'm1', fix: 'trim', lines: [2000] }]], ['chat:voiceOverFit', [{ sessionId: 's1', messageId: 'm1', fix: 'trim', lines: [0.5] }]],
    ['chat:voiceOverFit', [{ sessionId: 's1', messageId: 'm1', fix: 'trim', lines: 2 }]], ['chat:voiceOverFit', [{ sessionId: 's1', messageId: 'm1', fix: 'trim', lines: ['1'] }]],
    ['chat:voiceOverFit', [{ sessionId: 's1', messageId: 'm1', fix: 'trim', line: 0 }]], ['chat:voiceOverFit', [{ sessionId: 's1', messageId: 'm1', fix: 'trim', speedPercent: 110 }]],
    ['chat:voiceOverFit', [{ sessionId: '../s', messageId: 'm1', fix: 'trim' }]], ['chat:voiceOverFit', []],
    ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, voiceId: 'kokoro:af_heart', text: 'Hello again.' }]],
    ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 2 }]], ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 2, voiceId: null }]],
    ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 1999 }]], ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 2000 }]],
    ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: -1 }]], ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 1.5 }]],
    ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: '1' }]], ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1' }]],
    ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, speed: 1.25 }]], ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, speed: 1 }]],
    ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, path: '/x' }]], ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, voiceId: '../x' }]],
    ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, voiceId: 7 }]], ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, text: '  ' }]],
    ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, text: 'a'.repeat(8000) }]], ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, text: 'a'.repeat(8001) }]],
    ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, text: 5 }]], ['chat:narrateRedo', [{ sessionId: '../s', messageId: 'm1', part: 0 }]],
    ['chat:narrateRedo', [{ sessionId: 's1', messageId: '', part: 0 }]], ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm'.repeat(129), part: 0 }]],
    ['chat:narrateRedo', []], ['chat:narrateRedo', [null]], ['chat:narrateRedo', [[]]], ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0 }, 1]],
    ['chat:narrateRedoAll', [{ sessionId: 's1', messageId: 'm1', voiceId: 'Samantha' }]], ['chat:narrateRedoAll', [{ sessionId: 's1', messageId: 'm1' }]],
    ['chat:narrateRedoAll', [{ sessionId: 's1', messageId: 'm1', part: 1 }]], ['chat:narrateRedoAll', [{ sessionId: 's1', messageId: 'm1', text: 'x' }]],
    ['chat:narrateVersion', [{ sessionId: 's1', messageId: 'm1', part: 0, version: 1 }]], ['chat:narrateVersion', [{ sessionId: 's1', messageId: 'm1', part: 0, version: 999 }]],
    ['chat:narrateVersion', [{ sessionId: 's1', messageId: 'm1', part: 0, version: 0 }]], ['chat:narrateVersion', [{ sessionId: 's1', messageId: 'm1', part: 0, version: 1000 }]],
    ['chat:narrateVersion', [{ sessionId: 's1', messageId: 'm1', part: 0 }]], ['chat:narrateVersion', [{ sessionId: 's1', messageId: 'm1', part: 0, version: 2, voiceId: 'x' }]],
    ['chat:voiceOverRedo', [{ sessionId: 's1', messageId: 'm1', line: 3, voiceId: null, text: 'Line.' }]], ['chat:voiceOverRedo', [{ sessionId: 's1', messageId: 'm1', part: 3 }]],
    ['chat:voiceOverRedo', [{ sessionId: 's1', messageId: 'm1', line: 3, sourcePath: '/v.mp4' }]], ['chat:voiceOverRedo', [{ sessionId: 's1', messageId: 'm1', line: 2000 }]],
    ['chat:voiceOverRedoAll', [{ sessionId: 's1', messageId: 'm1', voiceId: 'v_abc' }]], ['chat:voiceOverRedoAll', [{ sessionId: 's1', messageId: 'm1', line: 1 }]],
    ['chat:voiceOverVersion', [{ sessionId: 's1', messageId: 'm1', line: 0, version: 2 }]], ['chat:voiceOverVersion', [{ sessionId: 's1', messageId: 'm1', part: 0, version: 2 }]],
    ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, speedPercent: 80 }]], ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, speedPercent: 125, voiceId: null }]],
    ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, speedPercent: 100 }]], ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, speedPercent: 75 }]],
    ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, speedPercent: 110.5 }]], ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, speedPercent: 1.1 }]],
    ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, speedPercent: '110' }]], ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, speedPercent: null }]],
    ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, speedPercent: 0 }]], ['chat:narrateRedo', [{ sessionId: 's1', messageId: 'm1', part: 0, speedPercent: 200 }]],
    ['chat:narrateRedoAll', [{ sessionId: 's1', messageId: 'm1', speedPercent: 90 }]], ['chat:narrateRedoAll', [{ sessionId: 's1', messageId: 'm1', speedPercent: 95 }]],
    ['chat:voiceOverRedo', [{ sessionId: 's1', messageId: 'm1', line: 1, speedPercent: 110 }]], ['chat:voiceOverRedo', [{ sessionId: 's1', messageId: 'm1', line: 1, speedPercent: 111 }]],
    ['chat:voiceOverRedoAll', [{ sessionId: 's1', messageId: 'm1', speedPercent: 125 }]], ['chat:voiceOverRedoAll', [{ sessionId: 's1', messageId: 'm1', speedPercent: -100 }]],
    ['chat:narrateVersion', [{ sessionId: 's1', messageId: 'm1', part: 0, version: 1, speedPercent: 100 }]], ['chat:voiceOverVersion', [{ sessionId: 's1', messageId: 'm1', line: 0, version: 1, speedPercent: 100 }]],
    ['chat:narrate', [{ sessionId: 's1', script: 'x' }]], ['chat:convert', [{ sessionId: 's1' }]], ['voice:voiceMake', [{}]],
  ];
  const dataUrl = 'data:audio/mp4;base64,AAAAAAAA';
  const message = { id: 'm', role: 'assistant', content: '', audio: [{ src: dataUrl, mime: 'audio/mp4', name: 'a.m4a' }],
    transcript: { files: [{ format: 'txt', name: 'a.txt', mime: 'text/plain', src: 'data:text/plain;base64,aGk=' }], segments: [] },
    voiceOver: { files: [{ format: 'srt', name: 'a.srt', mime: 'application/x-subrip', src: 'data:application/x-subrip;base64,aGk=' }], path: '/v/a.mp4', sourcePath: '/v/source.mp4',
      lines: [{ start: 0, end: 1, text: 'hi', tempo: 1, version: 2, versions: [{ n: 1, text: 'hi', src: dataUrl, mime: 'audio/mp4', natural: 0.8 }, { n: 2, text: 'hello', src: dataUrl, mime: 'audio/mp4', natural: 0.9 }] }, { start: 1, end: 2, text: 'x', tempo: 1 }] },
    spoken: { task: 'convert', convert: { source: 'a.mp4', voice: 'Emma', kind: 'video', path: '/v/b.mp4' }, parts: [{ title: null, text: 'hi', versions: [{ n: 1, text: 'hi', src: dataUrl, mime: 'audio/mp4' }] }] } };
  const recorded = {
    requests: requests.map((input) => ({ input: JSON.parse(JSON.stringify(input ?? null)), problem: phoneVoiceRequestProblem(JSON.parse(JSON.stringify(input ?? null))) })),
    params: params.map((input) => ({ input, problem: phoneVoiceParamsProblem(input) })),
    options: { input: options, output: phoneVoiceOptionsView(options) },
    redo: redo.map(([channel, input]) => ({ channel, input, problem: phoneVoiceRedoProblem(channel, input) })),
    fetches: fetches.map((input) => ({ input, problem: phoneVoiceFetchProblem(input) })),
    views: views.map((input) => ({ input, output: phoneVoiceFetchView(input) })),
    message: { input: message, output: phoneVoiceMessage(message) },
  };
  const path = join(__dirname, '../../../crates/nekko-remote/tests/golden/phone-voice.json');
  if (process.env.UPDATE_GOLDEN) writeFileSync(path, `${JSON.stringify(recorded, null, 1)}\n`);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(JSON.parse(JSON.stringify(recorded)));
});
