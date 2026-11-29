import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { emptyLiveActivity } from '@nekko-agent/shared';
import type { LiveRun } from '../../liveRuns.js';
import { TurnActivityStatus, quietFor, turnActivityLabel } from './TurnActivityStatus.js';

const call = { id: 't', name: 'bash', input: {} };
const run = (overrides: Partial<LiveRun> = {}): LiveRun => ({
  sessionId: 's', blocks: [{ kind: 'activity', items: [{ kind: 'tool', call, startedAt: 1000, endedAt: 2100, failed: true }] }],
  tools: [call], startedAt: 1000, activity: emptyLiveActivity(1000), text: '', reasoning: '', reasoningStartedAt: 0,
  reasoningMs: 0, outputTokens: 0, inputTokens: 0, decodeMs: 0, stepMark: { blocks: [], text: '', reasoning: '' }, ...overrides,
});

describe('whole-turn visibility', () => {
  it('does not confuse a completed failed tool with a running tool', () => {
    expect(turnActivityLabel(run())).toBe('Tools finished · Nekko is working');
    expect(turnActivityLabel(run({ blocks: [{ kind: 'activity', items: [{ kind: 'tool', call, startedAt: 1000 }] }] }))).toBe('Running 1 tool');
  });
  it('keeps the current state explicit after reasoning or narration', () => {
    expect(turnActivityLabel(run({ reasoningStartedAt: 2200 }))).toBe('Thinking');
    expect(turnActivityLabel(run({ generation: { chars: 20, startedAt: 2200, lastAt: 2300 }, blocks: [{ kind: 'text', text: 'Checking the result.' }] }))).toBe('Nekko is responding');
  });
  it('prioritizes approval and retries over generic waiting', () => {
    const retry = run({ retrying: { attempt: 1, maxAttempts: 3, delayMs: 1000, reason: 'busy', at: 2200 } });
    expect(turnActivityLabel(retry)).toBe('Waiting to retry the model');
    expect(turnActivityLabel(retry, 't')).toBe('Waiting for your approval');
  });
  it('names background work instead of a model wait while Claude Code holds a quiet turn open', () => {
    const quiet = run({ blocks: [], tools: [] });
    expect(turnActivityLabel(quiet)).toBe('Nekko is working');
    expect(turnActivityLabel(quiet, undefined, 1)).toBe('Waiting on 1 background task');
    expect(turnActivityLabel(quiet, undefined, 2)).toBe('Waiting on 2 background tasks');
    expect(turnActivityLabel(run(), undefined, 2)).toBe('Tools finished · Nekko is working');
    expect(turnActivityLabel(run({ blocks: [...run().blocks, { kind: 'text', text: 'Only the checks are still going.' }] }), undefined, 2)).toBe('Waiting on 2 background tasks');
    expect(turnActivityLabel(run({ reasoningStartedAt: 2200, blocks: [], tools: [] }), undefined, 2)).toBe('Thinking');
  });
  it('names a quiet Claude Code start, and says how long a wait has been silent', () => {
    const quiet = run({ blocks: [], tools: [] });
    expect(turnActivityLabel({ ...quiet, phase: 'launching' })).toBe('Starting Claude Code');
    expect(turnActivityLabel({ ...quiet, phase: 'hooks' })).toBe('Running session hooks');
    expect(turnActivityLabel({ ...quiet, phase: 'finishing' })).toBe('Finishing up');
    expect(turnActivityLabel({ ...quiet, phase: 'thinking' })).toBe('Thinking');
    expect(turnActivityLabel({ ...quiet, phase: 'requesting' })).toBe('Nekko is working');
    expect(quietFor('Waiting on 2 background tasks', 1000, 1000 + 59_000)).toBe('');
    expect(quietFor('Waiting on 2 background tasks', 1000, 1000 + 245_000)).toBe('Last activity 4m 5s ago');
    expect(quietFor('Running 1 tool', 1000, 1000 + 245_000)).toBe('');
  });
  it('names who is working and with what verb', () => {
    const cc = { worker: 'Claude Code', verb: 'ruminating' };
    expect(turnActivityLabel(run({ blocks: [], tools: [] }), undefined, 0, cc)).toBe('Claude Code is ruminating');
    expect(turnActivityLabel(run(), undefined, 0, { worker: 'Nekko', verb: 'percolating' })).toBe('Tools finished · Nekko is percolating');
    expect(turnActivityLabel(run({ generation: { chars: 20, startedAt: 2200, lastAt: 2300 }, blocks: [{ kind: 'text', text: 'x' }] }), undefined, 0, cc)).toBe('Claude Code is responding');
  });
  it('labels elapsed time as the whole turn, not the last 1.1 second tool', () => {
    vi.spyOn(Date, 'now').mockReturnValue(62000);
    try {
      const html = renderToStaticMarkup(<TurnActivityStatus run={run()} />);
      expect(html).toContain('Turn elapsed 1m 1s');
      expect(html).toContain('Tools finished');
      expect(html).toContain('Tool times measure individual calls');
    } finally { vi.restoreAllMocks(); }
  });
});
