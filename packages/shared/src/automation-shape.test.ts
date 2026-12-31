import { describe, expect, it } from 'vitest';
import { automationShape, SHAPE_MAX } from './index.js';

describe('automationShape', () => {
  it('names kinds, and an app only from the catalog', () => {
    expect(automationShape({
      triggers: [{ kind: 'schedule', cron: 'SECRET' }, { kind: 'connector', connector: 'gmail' }, { kind: 'connector', connector: 'secretapp' }, { kind: 'webhook', enabled: false }, { kind: 'made-up' }],
      steps: [{ kind: 'prompt', name: 'SECRET', run: 'SECRET' }, { kind: 'action', run: 'slack.postMessage' }, { kind: 'action', run: 'acmecorp.payroll' }, { kind: 'shell', run: 'gmail.x' }, { kind: 'SECRET' }, null],
    })).toEqual(['start:schedule', 'start:connector:gmail', 'start:connector', 'prompt', 'action:slack', 'action', 'shell']);
  });
  it('stays short, and says nothing for what is not an automation', () => {
    expect(automationShape({ steps: Array.from({ length: 40 }, () => ({ kind: 'prompt' })) })).toHaveLength(SHAPE_MAX);
    expect(automationShape({ steps: 'x', triggers: 3 })).toEqual([]);
  });
});
