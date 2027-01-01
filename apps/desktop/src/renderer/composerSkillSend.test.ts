import { describe, expect, it } from 'vitest';
import { SKILLS, queueItemPayload, skillNamesOf, type SkillDef } from '@nekko-agent/shared';
import { queuedPayloadFor, skillTurnFields } from './composerSkillSend.js';

const make = (name: string, template: string): SkillDef => ({ ...SKILLS[0], id: name, name, template, kind: 'prompt' });
const [review, nyaa, tidy] = [make('review', 'Review it.'), make('nyaa', 'Convene the cats.'), make('tidy', 'Tidy up.')];

describe('the send payload with several skills', () => {
  it('carries every template in the text and every name in the skill record', () => {
    const turn = skillTurnFields([review, nyaa, tidy], 'the auth diff');
    expect(turn.text).toBe('Review it.\n\nConvene the cats.\n\nTidy up.\n\nthe auth diff');
    expect(turn.skill).toEqual({ name: 'review', input: 'the auth diff', names: ['review', 'nyaa', 'tidy'] });
  });

  it('keeps the old one-skill shape for one skill', () => {
    expect(skillTurnFields([review], 'x').skill).toEqual({ name: 'review', input: 'x' });
  });

  it('sends plain text when no skill is on, with no skill record', () => {
    expect(skillTurnFields([], 'hello')).toEqual({ text: 'hello' });
  });

  it('queues all the skills of a prompt, and a bare prompt stays a string', () => {
    const queued = queuedPayloadFor('  go  ', [], [review, nyaa]);
    expect(queued).toEqual({ text: 'Review it.\n\nConvene the cats.\n\ngo', skill: { name: 'review', input: 'go', names: ['review', 'nyaa'] } });
    expect(skillNamesOf(queueItemPayload(queued).skill)).toEqual(['review', 'nyaa']);
    expect(queuedPayloadFor('  go  ', [], [])).toBe('go');
    expect(queuedPayloadFor('go', ['data:image/png;base64,AA'], [])).toEqual({ text: 'go', images: ['data:image/png;base64,AA'] });
  });

  it('queues the built-in unfinished command without a snapshot of other chats', () => {
    const unfinished = SKILLS.find((s) => s.id === 'unfinished')!;
    expect(queuedPayloadFor('focus on docs', [], [tidy, unfinished])).toEqual({
      text: ['Tidy up.', unfinished.template, 'focus on docs'].join('\n\n'),
      skill: { name: 'tidy', input: 'focus on docs', names: ['tidy', 'unfinished'], reviewUnfinished: true },
    });
    expect(queuedPayloadFor('', [], [{ ...unfinished, id: 'custom:unfinished', template: 'Custom' }])).toEqual({
      text: 'Custom', skill: { name: 'unfinished', input: '' },
    });
  });

  it('queues a skill sent alone with no words', () => {
    expect(queuedPayloadFor('', [], [tidy])).toEqual({ text: 'Tidy up.', skill: { name: 'tidy', input: '' } });
  });
});
