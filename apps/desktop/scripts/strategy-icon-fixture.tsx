// The real Strategy row of a chat turn, alone on a page: a Fusion turn that can
// delegate, so the row shows its leading mark, the summary and the bots glyph.
import React from 'react';
import { createRoot } from 'react-dom/client';
import type { TurnStrategy } from '@nekko-agent/shared';
import { TurnStrategyRow } from '../src/renderer/components/agent-console/TurnStrategyRow';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';

const strategy: TurnStrategy = {
  tools: 'code', orchestration: 'coordinator', modelId: 'gpt-5', subagentsDeferred: true, providerId: 'openai',
  route: { quality: 'normal', complex: true, fusion: 'balanced' }, toolCount: 12, codeTools: 9, effort: 'high', execution: 'worktree',
};

Object.assign(window, {
  fixture: {
    mount: () => createRoot(document.getElementById('root')!).render(
      <main className="bg-surface p-5 text-ink" style={{ width: 460 }}>
        <TurnStrategyRow strategy={strategy} />
      </main>,
    ),
  },
});
