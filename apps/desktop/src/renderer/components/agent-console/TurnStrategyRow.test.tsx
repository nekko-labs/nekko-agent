import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TurnStrategy } from '@nekko-agent/shared';
import { TurnStrategyRow, strategyMetrics, strategySubagent, strategySummary } from './TurnStrategyRow.js';

const claude: TurnStrategy = { tools: 'claude-code', orchestration: 'external', modelId: 'claude-opus-5-5', subagentModelId: 'sonnet', providerId: 'cc' };
const fusion: TurnStrategy = {
  tools: 'code', orchestration: 'coordinator', reason: 'requested', modelId: 'gpt-5', subagentsDeferred: true,
  providerId: 'cloud', effort: 'high', toolCount: 4, codeTools: 38, execution: 'worktree',
  route: { quality: 'normal', fusion: 'local-first', complex: true, switched: true, reason: 'Local was busy.' },
};

describe('TurnStrategyRow', () => {
  it('says the strategy in one line', () => {
    expect(strategySummary(claude)).toEqual(['Claude Code', 'claude-opus-5-5']);
    expect(strategySubagent(claude)).toBe('sonnet');
    expect(strategySummary(fusion)).toEqual(['Code mode · Orchestration', 'Fusion → gpt-5']);
    expect(strategySubagent(fusion)).toBe('at delegation');
    expect(strategySubagent({ tools: 'none', orchestration: 'direct' })).toBe('');
    expect(strategySummary({ tools: 'list', orchestration: 'direct', modelId: 'm', route: { quality: 'cheap', complex: false } })).toEqual(['Tool list', 'Auto → m']);
    expect(strategySummary({ tools: 'acp-agent', orchestration: 'external' })).toEqual(['Agent app']);
  });

  it('starts collapsed with an icon and keeps the metrics out of the page', () => {
    const html = renderToStaticMarkup(<TurnStrategyRow strategy={fusion} />);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('data-gf-icon="brain-gear"');
    expect(html).toContain('Code mode · Orchestration · Fusion → gpt-5');
    expect(html).toContain('data-gf-icon="bots"');
    expect(html).toContain('at delegation');
    expect(html).not.toContain('data-strategy-metrics');
  });

  it('lists only the metrics the turn recorded', () => {
    expect(strategyMetrics(fusion, 'ChatGPT · Personal')).toEqual([
      ['Tools', 'Code mode · 4 + 38 in code'],
      ['Role', 'Orchestration · requested'],
      ['Fusion', 'Local first · complex · switched provider', 'Local was busy.'],
      ['Model', 'gpt-5'],
      ['Provider', 'ChatGPT · Personal'],
      ['Sub-agents', 'At delegation'],
      ['Effort', 'High'],
      ['Runs in', 'Worktree'],
    ]);
    expect(strategyMetrics(claude)).toEqual([
      ['Tools', 'Claude Code'], ['Role', 'Managed by Claude Code'], ['Model', 'claude-opus-5-5'], ['Provider', 'cc'], ['Sub-agents', 'sonnet'],
    ]);
  });
});
