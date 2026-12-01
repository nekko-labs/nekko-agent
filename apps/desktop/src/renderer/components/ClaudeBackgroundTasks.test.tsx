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

describe('Per-task status rows (#3781)', () => {
  it('shows working glyph and kind label for a running command', () => {
    const items: BackgroundItem[] = [{ id: 'b1', kind: 'command', name: 'Run tests', status: 'running' }];
    const html = renderToStaticMarkup(<BackgroundWork tasks={1} agents={[]} items={items} />);
    expect(html).toContain('data-background-item="b1"');
    expect(html).toContain('data-status="running"');
    expect(html).toContain('Command');
    expect(html).toContain('Working'); // aria-label from StatusIcon working
  });

  it('shows summary as detail when running with progress', () => {
    const items: BackgroundItem[] = [{ id: 'b1', kind: 'command', name: 'Run tests', status: 'running', detail: 'Running 42 tests', duration_ms: 5000 }];
    const html = renderToStaticMarkup(<BackgroundWork tasks={1} agents={[]} items={items} />);
    expect(html).toContain('Running 42 tests');
    expect(html).not.toContain('5m'); // summary replaces duration label
  });

  it('shows duration when running without summary', () => {
    const items: BackgroundItem[] = [{ id: 'b1', kind: 'command', name: 'Run tests', status: 'running', duration_ms: 65000 }];
    const html = renderToStaticMarkup(<BackgroundWork tasks={1} agents={[]} items={items} />);
    expect(html).toContain('Command · running 1m 5s');
  });

  it('shows error glyph and failed detail', () => {
    const items: BackgroundItem[] = [{ id: 'b1', kind: 'command', name: 'Run tests', status: 'failed', detail: 'exit code 1' }];
    const html = renderToStaticMarkup(<BackgroundWork tasks={1} agents={[]} items={items} />);
    expect(html).toContain('data-status="failed"');
    expect(html).toContain('Command · failed: exit code 1');
    expect(html).toContain('Stopped on an error'); // aria-label from StatusIcon error
  });

  it('shows done glyph for completed', () => {
    const items: BackgroundItem[] = [{ id: 'b1', kind: 'command', name: 'Run tests', status: 'completed' }];
    const html = renderToStaticMarkup(<BackgroundWork tasks={1} agents={[]} items={items} />);
    expect(html).toContain('data-status="completed"');
    expect(html).toContain('Command · done');
    expect(html).toContain('Done'); // aria-label from StatusIcon done (undefined status)
  });

  it('shows watching glyph for paused', () => {
    const items: BackgroundItem[] = [{ id: 'b1', kind: 'watch', name: 'Watch PR', status: 'paused' }];
    const html = renderToStaticMarkup(<BackgroundWork tasks={1} agents={[]} items={items} />);
    expect(html).toContain('data-status="paused"');
    expect(html).toContain('Watch · paused');
    expect(html).toContain('Idle, watching'); // aria-label from StatusIcon idle
  });

  it('formatDuration formats milliseconds correctly', () => {
    const running = (ms: number): BackgroundItem => ({ id: 'b1', kind: 'command', name: 'x', status: 'running', duration_ms: ms });
    expect(renderToStaticMarkup(<BackgroundWork tasks={1} agents={[]} items={[running(65000)]} />)).toContain('1m 5s');
    expect(renderToStaticMarkup(<BackgroundWork tasks={1} agents={[]} items={[running(120000)]} />)).toContain('2m');
    expect(renderToStaticMarkup(<BackgroundWork tasks={1} agents={[]} items={[running(30000)]} />)).toContain('30s');
  });

  it('counts only what is still running, and puts no glyph on the heading over rows that have one', () => {
    const items: BackgroundItem[] = [
      { id: 'c1', kind: 'command', name: 'Run the benchmark', status: 'failed', detail: 'exit code 1' },
      { id: 'c2', kind: 'command', name: 'Serve ollama', status: 'running' },
      { id: 'w1', kind: 'watch', name: 'Watch the pipeline', status: 'running' },
    ];
    const html = renderToStaticMarkup(<BackgroundWork tasks={3} agents={[]} items={items} />);
    expect(html).toContain('Waiting on 1 background command and 1 watch');
    // The heading is the first paragraph; its rows come after it.
    expect(html.split('</p>')[0]).not.toContain('role="img"');
    const done = items.map((i) => ({ ...i, status: 'completed' as const }));
    expect(renderToStaticMarkup(<BackgroundWork tasks={0} agents={[]} items={done} />)).toContain('Finished in the background');
  });
});
