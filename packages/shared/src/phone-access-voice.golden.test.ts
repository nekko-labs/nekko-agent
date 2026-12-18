import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { phoneVoiceFetchProblem, phoneVoiceFetchView, phoneVoiceMessage, phoneVoiceOptionsView, phoneVoiceParamsProblem, phoneVoiceRequestProblem } from './phone-access-voice.js';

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
    { ...base, task: 'transcribe', prompt: undefined, params: { transcribeLanguage: '../x' } }];
  const params: unknown[] = [{}, null, [], 'x', { voiceId: '../x' }, { voiceId: '-v' }, { voiceId: ' Samantha' }, { voiceId: 'Samantha' },
    { voiceId: 'Eddy (English (US))' }, { voiceId: 'a/b' }, { voiceId: 'a\\b' }, { voiceId: 'x'.repeat(101) }, { voiceId: 7 }, { voiceId: '..' },
    { speed: 0.5 }, { speed: 2 }, { speed: 0.49 }, { speed: 2.01 }, { speed: '1' }, { speed: null }, { maxPause: 0.25 }, { maxPause: 5 }, { maxPause: 0 },
    { speakerCount: 0 }, { speakerCount: 1 }, { speakerCount: 2 }, { speakerCount: 6 }, { speakerCount: 7 }, { speakerCount: 2.5 },
    { style: 'loud' }, { format: 'flac' }, { script: 'mine' }, { originalSound: 'keep' }, { loudness: 'none' }, { noiseStrength: 'extreme' },
    { transcriptFiles: 'both' }, { skipCode: 'yes' }, { highPass: true }, { task: 'convert' }, { task: 'x' }, { unknown: 1 }];
  const options = { voices: [{ id: 'kokoro:af_heart', name: 'Heart', locale: 'en-US', engine: 'kokoro', sample: 'Warm', path: '/secret' },
    { id: 'Samantha', name: 'Samantha', locale: 'en_US' }, { id: '../bad', name: 'bad' }, { id: '-flag', name: 'bad' }],
  madeVoices: [{ id: 'v_1', name: 'Mum', consent: { statement: 'x' }, path: '/secret' }, { id: '/etc', name: 'bad' }],
  ready: { kokoro: true, convert: 'yes', ffmpeg: true, enabled: true, packs: ['kokoro'] }, consent: [{ statement: 's' }] };
  const fetches: unknown[][] = [['s1', 'm1', 'audio', 0, 0], ['s1', 'm1', 'saved', 0, 3145728], ['s1', 'm1', 'transcript', 1, 0],
    ['s1', 'm1', 'voiceOver', 0, 0], ['s1', 'm1', 'path', 0, 0], ['s1', 'm1', 'audio', -1, 0], ['s1', 'm1', 'audio', 32, 0], ['s1', 'm1', 'audio', 0, -1],
    ['s1', 'm1', 'audio', 0, 200000001], ['s1', 'm1', 'audio', 0.5, 0], ['../x', 'm1', 'audio', 0, 0], ['s1', '', 'audio', 0, 0], ['s1', 'm1', 'audio', 0], ['s1', 'm1', 'audio', 0, 0, 1]];
  const views: unknown[] = [{ name: 'a.m4a', mime: 'audio/mp4', total: 10, offset: 0, chunk: 'AAAA', done: true, path: '/secret' },
    { chunk: 'AA AA', total: 1, offset: 0 }, { chunk: 'AAAA', total: 1.5, offset: 0 }, null, { chunk: 'A'.repeat(4194305), total: 1, offset: 0 }];
  const dataUrl = 'data:audio/mp4;base64,AAAAAAAA';
  const message = { id: 'm', role: 'assistant', content: '', audio: [{ src: dataUrl, mime: 'audio/mp4', name: 'a.m4a' }],
    transcript: { files: [{ format: 'txt', name: 'a.txt', mime: 'text/plain', src: 'data:text/plain;base64,aGk=' }], segments: [] },
    voiceOver: { files: [{ format: 'srt', name: 'a.srt', mime: 'application/x-subrip', src: 'data:application/x-subrip;base64,aGk=' }], path: '/v/a.mp4' },
    spoken: { task: 'convert', convert: { source: 'a.mp4', voice: 'Emma', kind: 'video', path: '/v/b.mp4' }, parts: [{ title: null, text: 'hi', versions: [{ n: 1, text: 'hi', src: dataUrl, mime: 'audio/mp4' }] }] } };
  const recorded = {
    requests: requests.map((input) => ({ input: JSON.parse(JSON.stringify(input ?? null)), problem: phoneVoiceRequestProblem(JSON.parse(JSON.stringify(input ?? null))) })),
    params: params.map((input) => ({ input, problem: phoneVoiceParamsProblem(input) })),
    options: { input: options, output: phoneVoiceOptionsView(options) },
    fetches: fetches.map((input) => ({ input, problem: phoneVoiceFetchProblem(input) })),
    views: views.map((input) => ({ input, output: phoneVoiceFetchView(input) })),
    message: { input: message, output: phoneVoiceMessage(message) },
  };
  const path = join(__dirname, '../../../crates/nekko-remote/tests/golden/phone-voice.json');
  if (process.env.UPDATE_GOLDEN) writeFileSync(path, `${JSON.stringify(recorded, null, 1)}\n`);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(JSON.parse(JSON.stringify(recorded)));
});
