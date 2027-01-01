import type { Session } from '@nekko-agent/shared';
import { describe, expect, it } from 'vitest';
import { changedOptions, composerOptions } from './continueOptions.js';

const chat = (patch: Partial<Session> = {}) => ({ id: 's', title: '', messages: [], createdAt: 1, updatedAt: 1, ...patch }) as Session;
const options = (patch?: Partial<Session>, model = 'opus') => composerOptions(chat(patch), 'claude', model);

describe('changedOptions', () => {
  it('names what the user changed, in the composer order', () => {
    expect(changedOptions(options({ effort: 'high' }), options({ effort: 'low', disabledTools: ['bash'] }, 'sonnet'))).toEqual(['model', 'effort', 'tools']);
    expect(changedOptions(options(), options({ mode: 'yolo' }))).toEqual(['mode']);
  });

  it('does not call an unset, off or reordered choice a change', () => {
    expect(changedOptions(options({ disabledTools: ['a', 'b'] }), options({ disabledTools: ['b', 'a'], offline: false, savedPromptIds: [], fusionPrimary: null }))).toEqual([]);
  });

  it('ignores what a turn changes by itself', () => {
    expect(changedOptions(options(), options({ allowedMcpTools: ['x'], title: 'Named', updatedAt: 9 }))).toEqual([]);
  });

  it('says nothing changed when either side is unknown', () => {
    expect(changedOptions(undefined, options())).toEqual([]);
    expect(changedOptions(options(), null)).toEqual([]);
  });
});
