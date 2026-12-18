// @vitest-environment jsdom
import { beforeEach, expect, it } from 'vitest';
import { SKILLS } from '@nekko-agent/shared';
import { readSaved, useFleet } from './fleet.js';
import { applySetup, paramsOf, parseProposal, recommend, recommendAll, setupBrief } from './fleetSetup.js';

beforeEach(() => {
  localStorage.clear();
  useFleet.setState({ profile: null });
  useFleet.getState().load('p');
});

it('reads a model size from its id', () => {
  expect(paramsOf('qwen3-32b')).toBe(32);
  expect(paramsOf('llama3.2-3b')).toBe(3);
  expect(paramsOf('qwen3:0.6b')).toBe(0.6);
  expect(paramsOf('gpt-oss')).toBe(0);
});

it('recommends a part from what each computer has and whether someone uses it', () => {
  expect(recommend({ id: 'studio', name: 'Studio', online: true, models: ['llama3.2-3b', 'qwen3-32b'], activity: 'free' }))
    .toMatchObject({ takesWork: true, model: 'qwen3-32b', role: 'Dedicated', largestTask: 'Heavy' });
  // This computer is its person's: small tasks only.
  expect(recommend({ id: 'here', name: 'This computer', online: true, models: ['qwen3-32b'] }))
    .toMatchObject({ takesWork: true, role: 'Personal', largestTask: 'Quick' });
  // Someone using it: it steps aside, and never takes Heavy.
  expect(recommend({ id: 'lap', name: 'Laptop', online: true, models: ['qwen3-32b'], activity: 'person' }))
    .toMatchObject({ role: 'Personal', largestTask: 'Standard' });
  expect(recommend({ id: 'mini', name: 'Mini', online: true, models: ['gemma3-1b'], activity: 'free' }).largestTask).toBe('Quick');
  expect(recommend({ id: 'vm', name: 'VM', online: false })).toMatchObject({ takesWork: false, why: expect.stringContaining('Offline') });
  expect(recommend({ id: 'box', name: 'Box', online: true, models: [] })).toMatchObject({ takesWork: false, why: 'No model loaded in its Model Server' });
});

it('reads an agent\'s setup block, and nothing that isn\'t one', () => {
  const p = parseProposal(JSON.stringify({ preference: 'Dedicated', computers: [
    { id: 'studio', name: 'Studio', takesWork: true, model: 'qwen3-32b', role: 'Dedicated', largestTask: 'Heavy', why: 'Big model' },
    { id: 'lap', name: 'Laptop', model: '', role: 'Owner', largestTask: 'Huge' },
    { name: 'no id' },
  ] }));
  expect(p?.preference).toBe('Dedicated');
  expect(p?.computers.map((c) => c.id)).toEqual(['studio', 'lap']);
  // No model means it can't take work; unknown words fall back.
  expect(p?.computers[1]).toMatchObject({ takesWork: false, role: 'Dedicated', largestTask: 'Standard' });
  expect(parseProposal('not json')).toBeNull();
  expect(parseProposal('{"computers":[]}')).toBeNull();
});

it('applies only what was reviewed, to computers this app knows, and pauses ones turned off', () => {
  useFleet.getState().setHost('lap', { model: 'm', tier: 'Quick', dedicated: false });
  const n = applySetup({ preference: 'Personal', computers: [
    { id: 'studio', name: 'Studio', takesWork: true, model: 'qwen3-32b', role: 'Dedicated', largestTask: 'Heavy', why: '' },
    { id: 'lap', name: 'Laptop', takesWork: false, model: 'm', role: 'Personal', largestTask: 'Quick', why: '' },
    { id: 'stranger', name: 'Not mine', takesWork: true, model: 'x', role: 'Dedicated', largestTask: 'Heavy', why: '' },
  ] }, ['here', 'studio', 'lap']);
  expect(n).toBe(1);
  const f = useFleet.getState();
  expect(f.hosts.studio).toEqual({ model: 'qwen3-32b', tier: 'Heavy', dedicated: true, paused: false });
  expect(f.hosts.lap.paused).toBe(true);
  expect(f.hosts.stranger).toBeUndefined();
  expect(f.preference).toBe('Personal');
  expect(readSaved('p').setupSeen).toBe(true);
});

it('opens setup once: on the first visit, not for someone who set computers up before', () => {
  expect(useFleet.getState().setupSeen).toBe(false);
  useFleet.getState().seeSetup();
  expect(readSaved('p').setupSeen).toBe(true);
  localStorage.setItem('fleet:q', JSON.stringify({ preference: 'Balanced', hosts: { a: { model: 'm', tier: 'Quick', dedicated: false } } }));
  expect(readSaved('q').setupSeen).toBe(true);
});

it('gives the agent only names, ids, models and presence, with the fleet-setup skill always built in', () => {
  const found = [{ id: 'studio', name: 'Studio', online: true, models: ['qwen3-32b'], activity: 'free' as const }];
  const brief = setupBrief(found, recommendAll(found));
  expect(brief).toContain('"modelsLoaded"');
  expect(brief).toContain('"inUseByAPerson": false');
  expect(brief).not.toMatch(/relay|route|key/i);
  const skill = SKILLS.find((s) => s.name === 'fleet-setup');
  expect(skill?.template).toContain('fleet-setup');
});
