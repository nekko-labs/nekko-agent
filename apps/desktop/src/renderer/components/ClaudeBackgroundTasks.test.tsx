import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BackgroundItem } from '@nekko-agent/shared';
import { BackgroundWork, ClaudeBackgroundTasks, backgroundWorkHeading, claudeBackgroundLabel } from './ClaudeBackgroundTasks.js';

const cmd = (id: string, name: string): BackgroundItem => ({ id, kind: 'command', name });
const watch = (id: string, name: string): BackgroundItem => ({ id, kind: 'watch', name });

describe('Claude Code background tasks', () => {
  it('says how many tasks still run after the turn, as a status line', () => {
    const html = renderToStaticMarkup(<ClaudeBackgroundTasks tasks={1} />);
    expect(html).toContain('role="status"');
    expect(html).toContain('still running 1 background task.');
    expect(claudeBackgroundLabel(2)).toBe('Claude Code is still running 2 background tasks');
  });
  it('shows nothing when none run', () => {
    expect(renderToStaticMarkup(<ClaudeBackgroundTasks tasks={0} />)).toBe('');
  });
});

describe('Background work under a finished turn (#3781)', () => {
  const agents = [
    { id: 's_a', title: 'Triage issues 1635-1776', detail: 'Running Bash: gh issue view 1644' },
    { id: 's_b', title: 'Fix #1909 narrow Agents drawer', detail: 'Thinking through the task.' },
  ];

  it('names background commands with a kind label', () => {
    const items = [cmd('b1', 'Run the iOS 27 simulator suite')];
    const html = renderToStaticMarkup(<BackgroundWork tasks={1} agents={[]} items={items} />);
    expect(html).toContain('Run the iOS 27 simulator suite');
    expect(html).toContain('Command');
    expect(html).toContain('Waiting on 1 background command. It continues here when one finishes.');
    // No background-names list when only commands (they are items now)
    expect(html).toContain('data-background-item="b1"');
  });

  it('shows only the heading during a live turn when items are present', () => {
    const items = [cmd('b1', 'Run the iOS 27 simulator suite')];
    const live = renderToStaticMarkup(<BackgroundWork tasks={1} agents={[]} items={items} live />);
    expect(live).toContain('Running in the background');
    expect(live).not.toContain('It continues here');
    // No items when live and nothing: returns null
    expect(renderToStaticMarkup(<BackgroundWork tasks={1} agents={[]} live />)).toBe('');
  });

  it('lists each working sub-agent with what it is doing, and opens it', () => {
    const html = renderToStaticMarkup(<BackgroundWork tasks={2} agents={agents} items={[]} />);
    expect(html).toContain('Waiting on 2 sub-agents');
    expect(html).toContain('Triage issues 1635-1776');
    expect(html).toContain('Running Bash: gh issue view 1644');
    expect(html).toContain('data-background-agent="s_b"');
    expect(html).toContain('title="Open Fix #1909 narrow Agents drawer"');
    // Agents are counted once, not again as background tasks.
    expect(html).not.toContain('background task');
  });

  it('counts the background work by kind beside the sub-agents', () => {
    const items = [cmd('b1', 'x'), watch('w1', 'y')];
    const html = renderToStaticMarkup(<BackgroundWork tasks={3} agents={agents.slice(0, 1)} items={items} />);
    expect(html).toContain('Waiting on 1 sub-agent, 1 background command and 1 watch');
    // No "It continues here" when agents are present.
    expect(html).not.toContain('It continues here');
  });

  it('shows sub-agents before Claude Code has counted them', () => {
    expect(renderToStaticMarkup(<BackgroundWork tasks={0} agents={agents.slice(0, 1)} items={[]} />)).toContain('Waiting on 1 sub-agent');
  });

  it('backgroundWorkHeading counts each kind', () => {
    expect(backgroundWorkHeading(2, 1, 0, 0)).toBe('Waiting on 2 sub-agents and 1 background command');
    expect(backgroundWorkHeading(0, 2, 1, 0)).toBe('Waiting on 2 background commands and 1 watch');
    expect(backgroundWorkHeading(1, 0, 0, 0)).toBe('Waiting on 1 sub-agent');
    expect(backgroundWorkHeading(0, 1, 1, 1)).toBe('Waiting on 1 background command, 1 watch and 1 other task');
  });

  it('falls back to task-count label when no structured items received', () => {
    const html = renderToStaticMarkup(<BackgroundWork tasks={2} agents={[]} items={[]} />);
    expect(html).toContain('still running 2 background tasks');
  });
});
