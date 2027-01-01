import { describe, expect, it } from 'vitest';
import { DEFAULT_IMAGE_CHAT_PARAMS, type ChatMessage, type ImageCompanionStatus, type LocalModel } from '@nekko-agent/shared';
import { PHOTO_SHAPES, awaitStage, stageWrite, clipShapeFrom, againSize, detailOf, editChoice, lastPictureTime, nearestShape, pictureVersions, stepShare, stepsFor, switchedParams } from './photoStage.js';

it('keeps a manually chosen shape when another chat uses a photo', () => {
  const size = { width: 800, height: 600 };
  expect(clipShapeFrom('one', 'a', size)).not.toBeNull();
  expect(clipShapeFrom('one', 'a', size, true)).not.toBeNull();
  expect(clipShapeFrom('two', 'b', size)).not.toBeNull();
  expect(clipShapeFrom('one', 'a', size)).toBeNull();
});

const model = (id: string) => ({ id, name: id, modality: 'image' }) as LocalModel;
const status = (capabilities: string[], steps = 28, ready = true) => ({ capabilities, ready, label: '', files: [], missingBytes: 0, defaults: { steps, cfgScale: 1 } }) as unknown as ImageCompanionStatus;

describe('the photo stage', () => {
  it('reads detail from the steps a model was tuned for', () => {
    expect((['quick', 'standard', 'fine'] as const).map((d) => stepsFor(d, 28))).toEqual([14, 28, 42]);
    expect(detailOf(14, 28)).toBe('quick');
    expect(detailOf(4, 4)).toBe('standard');
    expect(detailOf(30, 28)).toBeNull();
    // One step cannot be halved, and nothing passes the engine's limit.
    expect(stepsFor('quick', 1)).toBe(1);
    expect(detailOf(1, 1)).toBe('standard');
    expect(stepsFor('fine', 100)).toBe(100);
  });

  it('sends an edit to a ready model that can change photos, and only when the chat\'s own cannot', () => {
    const models = [model('qwen'), model('klein'), model('kontext')];
    const statuses = { qwen: status(['create']), klein: status(['edit'], 20, false), kontext: status(['edit', 'create'], 4) };
    const choice = editChoice('qwen', models, statuses);
    expect(choice).toMatchObject({ kind: 'switched', model: { id: 'kontext' } });
    expect(editChoice('kontext', models, statuses)).toEqual({ kind: 'own' });
    expect(editChoice('qwen', models, { ...statuses, kontext: null })).toEqual({ kind: 'none' });
    // A clip model starts from the photo itself.
    expect(editChoice('wan', [model('wan')], { wan: status(['video']) })).toEqual({ kind: 'own' });
    if (choice.kind !== 'switched') throw new Error('expected a switch');
    const params = { ...DEFAULT_IMAGE_CHAT_PARAMS, modelId: 'qwen', steps: 14, seed: 9 };
    expect(switchedParams(params, statuses.qwen, choice)).toMatchObject({ modelId: 'kontext', steps: 2, cfgScale: 1, seed: 9 });
  });

  it('gives a clip the offered shape nearest its photo', () => {
    expect(nearestShape(PHOTO_SHAPES, { width: 4000, height: 3000 }).label).toBe('Landscape');
    expect(nearestShape(PHOTO_SHAPES, { width: 1170, height: 2532 }).label).toBe('Tall');
  });

  it('lists the chat\'s pictures with what each came from', () => {
    const generated = { modelId: 'm', width: 1, height: 1, steps: 1, cfgScale: 1, seed: 1, ms: 18000 };
    const messages = [
      { id: 'a', role: 'user', content: 'a fox' }, { id: 'b', role: 'assistant', content: '', images: ['one'], generated },
      { id: 'c', role: 'user', content: 'in snow', images: ['one'] }, { id: 'd', role: 'assistant', content: 'failed' },
      { id: 'e', role: 'user', content: 'in rain', images: ['one'] }, { id: 'f', role: 'assistant', content: '', images: ['two'], generated },
      { id: 'g', role: 'user', content: 'x' }, { id: 'h', role: 'assistant', content: '', images: ['nekko-blob:x'], generated },
    ] as ChatMessage[];
    expect(pictureVersions(messages).map((v) => [v.id, v.prompt, v.from])).toEqual([['b', 'a fox', []], ['f', 'in rain', ['one']]]);
    const two = [{ id: 'a', role: 'user', content: 'x' }, { id: 'b', role: 'assistant', content: '', images: ['one', 'nekko-blob:x', 'two'], generated }] as ChatMessage[];
    expect(pictureVersions(two).map((v) => [v.id, v.src]), 'each picture of one reply').toEqual([['b', 'one'], ['b#2', 'two']]);
    expect(lastPictureTime(messages, 'm')).toBe(18);
    expect(lastPictureTime(messages, 'other')).toBeNull();
  });

  it('reads the step a picture is on', () => {
    expect(stepShare('Generating a 1024×1024 image · step 7 of 28')).toBe(0.25);
    expect(stepShare('Loading the image model')).toBeNull();
  });

  it('asks for a clip again in a size the engine takes, and a picture at its own', () => {
    const meta = { modelId: 'm', steps: 1, cfgScale: 1, seed: 1, ms: 1 };
    const requested = { width: 1024, height: 512 };
    expect(againSize({ ...meta, width: 896, height: 448, video: { frames: 33, fps: 16, requested } })).toEqual(requested);
    expect(againSize({ ...meta, width: 832, height: 480, video: { frames: 33, fps: 16 } })).toEqual({ width: 1024, height: 576 });
    expect(againSize({ ...meta, width: 896, height: 1152 })).toEqual({ width: 896, height: 1152 });
  });

  it('only uses a different model when the selected model cannot edit', () => {
    expect(editChoice('mine', [], { mine: status(['edit']) })).toEqual({ kind: 'own' });
    expect(editChoice('clip', [], { clip: status(['video']) })).toEqual({ kind: 'own' });
  });
});

it('waits for a delayed Length save before writing the final value', async () => {
  const values: number[] = [];
  let release!: () => void;
  const delay = new Promise<void>(resolve => { release = resolve; });
  const first = stageWrite('chat', async () => { await delay; values.push(49); });
  const send = awaitStage('chat').then(() => values.push(100));
  const last = stageWrite('chat', async () => { values.push(81); });
  await Promise.resolve();
  expect(values).toEqual([]);
  release();
  await Promise.all([first, last, send]);
  expect(values).toEqual([49, 81, 100]);
});

it('waits for first-frame measurement and the resulting write before Send', async () => {
  const steps: string[] = [];
  let measured!: () => void, saved!: () => void;
  const size = new Promise<void>(resolve => { measured = resolve; });
  const write = new Promise<void>(resolve => { saved = resolve; });
  const frame = stageWrite('frame', async () => {
    await size;
    steps.push('measured');
    await write;
    steps.push('saved');
  });
  const send = awaitStage('frame').then(() => steps.push('sent'));
  await Promise.resolve();
  measured();
  await Promise.resolve();
  expect(steps).toEqual(['measured']);
  saved();
  await Promise.all([frame, send]);
  expect(steps).toEqual(['measured', 'saved', 'sent']);
});

it('retains the decoded shape during a length edit and applies a later preset last', async () => {
  let saved = { width: 1024, height: 576, videoFrames: 33 };
  let release!: () => void;
  const decode = new Promise<void>(resolve => { release = resolve; });
  const frame = stageWrite('clip', async () => { await decode; saved = { ...saved, width: 576, height: 1024 }; });
  const length = stageWrite('clip', async () => { saved = { ...saved, videoFrames: 49 }; return saved; });
  const preset = stageWrite('clip', async () => { saved = { width: 768, height: 768, videoFrames: 81 }; });
  release();
  await frame;
  expect(await length).toEqual({ width: 576, height: 1024, videoFrames: 49 });
  await preset;
  expect(saved).toEqual({ width: 768, height: 768, videoFrames: 81 });
});
