import { describe, expect, it } from 'vitest';
import { automationShape, automationWhy, phoneWorkflowsView, SHAPE_MAX } from './index.js';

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

describe('automationWhy', () => {
  const needs = [
    { kind: 'hypergate', id: 'gmail-app-password', label: 'gmail-app-password', stepIds: ['s'] },
    { kind: 'connector', id: 'gmail', label: 'Gmail', stepIds: ['s'] },
    { kind: 'connector', id: 'my-private-thing', label: 'x', stepIds: ['s'] },
    { kind: 'model', id: '', label: '', stepIds: [] },
    { kind: 'password=hunter22', id: 'x', stepIds: [] },
  ];
  const runs = [
    { id: 'q', workflowId: 'a', status: 'queued' },
    { id: 'r', workflowId: 'a', status: 'failure', reason: { kind: 'network' } },
    { id: 'o', workflowId: 'a', status: 'failure', reason: { kind: 'signIn' } },
  ];

  it('says why in fixed words, and names no key or account', () => {
    const [row] = phoneWorkflowsView({ workflows: [{ id: 'a', name: 'A', enabled: false, lastStatus: 'failure', autoPaused: { at: 1 }, needs }], runs });
    expect(row.why).toEqual(['paused', 'needs:hypergate', 'needs:connector:gmail', 'needs:connector', 'needs:model', 'run:network']);
    expect(JSON.stringify(row)).not.toMatch(/password|private/);
  });

  it('says nothing when nothing is wrong', () => {
    expect(automationWhy({ id: 'a', enabled: true, lastStatus: 'success', autoPaused: { at: 1 } }, runs)).toEqual([]);
    expect(phoneWorkflowsView({ workflows: [{ id: 'a', name: 'A' }] })[0]).not.toHaveProperty('why');
  });
});
