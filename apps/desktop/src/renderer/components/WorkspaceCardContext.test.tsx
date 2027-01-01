import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { SessionSummary } from '@nekko-agent/shared';

// The card reads the open chat's published context total from the store.
const state: Record<string, unknown> = {
  providers: [],
  models: [{ id: 'm', contextLength: 1_000_000 }],
  prsBySession: {},
  computers: [] as unknown[],
  computerCatalogs: {},
};
vi.mock('../store.js', () => ({
  useStore: (pick: (s: typeof state) => unknown) => pick(state),
  // store-archive.test covers the full rule; here a chat with nothing sent is a draft.
  isDraftChat: (sessions: SessionSummary[], id: string) => sessions.some((s) => s.id === id && s.messageCount === 0),
}));
const ctxEstimates: Record<string, number> = {};
vi.mock('../ctxEstimates.js', () => ({ useCtxEstimates: (pick: (s: Record<string, number>) => unknown) => pick(ctxEstimates) }));
const gitStatus: { current: unknown } = { current: null };
vi.mock('../useGitStatus.js', () => ({ useGitStatus: () => gitStatus.current }));
const compaction = vi.hoisted(() => ({ active: false }));
vi.mock('../compactionStatus.js', () => ({ useCompactionStore: () => compaction.active }));
import { WorkspaceCard, chatRenameTitle } from './WorkspaceCard.js';

const session = {
  id: 's1', title: 'Chat', modelId: 'm', providerId: 'p', transcriptTokens: 76_000,
  messageCount: 2, exchangeCount: 1, stalled: false, prUrls: [], imageCount: 0, createdAt: 0,
} as unknown as SessionSummary;

const card = (status: 'working' | 'done' | 'idle' | 'input' | 'error' = 'working', chat: SessionSummary = session) => renderToStaticMarkup(
  <WorkspaceCard workspace={null} session={chat} terminal={null} status={status} isActive={false} now={0} projects={[]} onOpen={() => {}} onClose={() => {}} />,
);

describe("folding a card's sub-agents", () => {
  const withKids = (extra: Record<string, unknown>) => renderToStaticMarkup(
    <WorkspaceCard workspace={null} session={session} terminal={null} status="idle" isActive={false} now={0} projects={[]} subAgentCount={2} onOpen={() => {}} onClose={() => {}} {...extra} />,
  );
  it('makes the sub-agent count a toggle that says whether the tree is shown', () => {
    const shown = withKids({ onToggleSubagents: () => {} });
    expect(shown).toMatch(/<button type="button" data-subagent-fold="true" aria-expanded="true"[^>]*title="Hide this chat&#x27;s sub-agents"/);
    expect(shown).toContain('2 sub-agents');
    const hidden = withKids({ subagentsHidden: true, onToggleSubagents: () => {} });
    expect(hidden).toMatch(/data-subagent-fold="true" aria-expanded="false"[^>]*title="Show this chat&#x27;s sub-agents"/);
    // Without a handler the count stays plain text.
    expect(withKids({})).not.toContain('data-subagent-fold');
  });
});

describe('workspace card archive control', () => {
  it('groups row actions outside timestamp space with hover, keyboard and touch access', () => {
    const html = card('idle', { ...session, lastReplyAt: -60_000 } as SessionSummary);
    expect(html).toContain('agent-chip-actions');
    expect(html).not.toContain('opacity-0');
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
    expect(css).toContain('.agent-chip-actions { display: none; }');
    expect(css).toContain('.agent-chip:is(:hover, :focus-within) .agent-chip-actions { display: flex; }');
    expect(css).toContain('@media (hover: none), (pointer: coarse)');
  });

  it('shows the archive glyph, the Archive name and the retention title', () => {
    const html = card();
    expect(html).toContain('aria-label="Archive Chat"');
    expect(html).toContain('title="Archive this chat (kept until you delete it)"');
    // The status may be a done check, but the action is the archive glyph: never an X or a check (#3021).
    const action = html.match(/<button[^>]*aria-label="Archive Chat"[^]*?<\/button>/)?.[0] ?? '';
    expect(action).toContain('data-gf-icon="archive"');
    expect(action).not.toContain('M18 6 6 18M6 6l12 12');
    expect(action).not.toContain('M20 6 9 17l-5-5');
  });

  it('offers a draft chat Delete with the trash glyph instead of Archive', () => {
    const html = card('idle', { ...session, messageCount: 0, exchangeCount: 0 } as SessionSummary);
    expect(html).not.toContain('aria-label="Archive Chat"');
    const action = html.match(/<button[^>]*aria-label="Delete Chat"[^]*?<\/button>/)?.[0] ?? '';
    expect(action).toContain('title="Delete draft"');
    expect(action).not.toContain('data-gf-icon="archive"');
  });

  it('keeps the last-reply time for done and idle cards, not working ones', () => {
    const replied = { ...session, lastReplyAt: -60_000 } as SessionSummary;
    expect(card('done', replied)).toContain('1 min ago');
    expect(card('idle', replied)).toContain('1 min ago');
    expect(card('working', replied)).not.toContain('min ago');
  });
});

describe('workspace card context readout', () => {
  it('shows the same total the open chat\'s composer gauge shows while unfinished', () => {
    ctxEstimates.s1 = 81_000;
    expect(card('idle', { ...session, activeWatchCount: 1 })).toContain('81k/1M');
    expect(card('working')).toContain('81k/1M');
  });

  it('hides context for implicit or explicit Done and archived chats, keeping model and PR metadata', () => {
    compaction.active = true;
    expect(card('done')).not.toContain('Compacting context');
    expect(card('working')).toContain('Compacting context');
    compaction.active = false;
    expect(card('done')).not.toContain('Context window:');
    expect(card('idle')).not.toContain('Context window:');
    expect(card('working', { ...session, archivedAt: 1 })).not.toContain('Context window:');
    expect(card('done')).toContain('title="m"');
    for (const status of ['working', 'input', 'error'] as const) expect(card(status)).toContain('Context window:');
    expect(card('idle', { ...session, activeWatchCount: 1 })).toContain('Context window:');
    expect(card('idle', { ...session, backgroundWatchCount: 1 })).toContain('Context window:');
    expect(card('idle', { ...session, exchangeCount: 0 })).toContain('Context window:');
  });

  it('falls back to the transcript estimate when the chat is not open', () => {
    delete ctxEstimates.s1;
    expect(card()).toContain('76k/1M');
  });

  it('prefers what Claude Code reported for a Claude Agent chat over the transcript estimate and model guess', () => {
    const claudeAgent = {
      ...session, modelId: 'opus', transcriptTokens: 3_000,
      claudeCodeContext: { used: 42_000, window: 200_000, model: 'claude-opus-5-5', modelId: 'opus' },
    } as unknown as SessionSummary;
    expect(card(undefined, claudeAgent)).toContain('42k/200k');
    // Switched to another model since: back to the estimate against the alias guess.
    expect(card(undefined, { ...claudeAgent, modelId: 'sonnet' })).toContain('3.0k/1M');
  });

  // Source pins, pending the wall e2e journey: the card's number is published
  // from ChatPane effects (on mount, on a context bundle from the host, and on
  // unmount), none of which a server render runs.
  it('publishes every included bundle item, not just the conversation (source pin)', () => {
    const chat = readFileSync(new URL('./ChatPane.tsx', import.meta.url), 'utf8');
    const publish = chat.match(/const publish = \(\) => \{[^]*?setSessionCtxEstimate\(sessionId, base \+ live\);/)?.[0] ?? '';
    expect(publish).toMatch(/bundle\.items\.filter\(\(i\) => i\.included\)\.reduce\(\(s, i\) => s \+ i\.tokens, 0\)/);
    expect(publish).not.toMatch(/source === 'conversation'/);
  });

  it('lets only the pane that draws the gauge publish, not the wall composer copy of the same chat (source pin)', () => {
    const chat = readFileSync(new URL('./ChatPane.tsx', import.meta.url), 'utf8');
    expect(chat).toMatch(/const publishesContext = surface !== 'composer' && !readOnly;/);
    // Both the publish effect and the clear-on-unmount effect are gated.
    expect(chat.match(/if \(!publishesContext\) return;/g)?.length).toBe(2);
  });
});

describe('workspace card model line and attention', () => {
  const render = (props: Partial<React.ComponentProps<typeof WorkspaceCard>> = {}) => renderToStaticMarkup(
    <WorkspaceCard workspace={null} session={{ ...session, modelId: 'claude-opus-5-5' } as SessionSummary} terminal={null} status={undefined}
      isActive={false} now={0} projects={[]} onOpen={() => {}} onClose={() => {}} {...props} />,
  );

  it('leads the model with its provider logo, the provider name only in the tooltip', () => {
    state.providers = [{ id: 'p', label: 'Claude', kind: 'anthropic' }];
    const html = render();
    expect(html).toContain('<span class="min-w-0 truncate">Opus 5.5</span>');
    expect(html.indexOf('data-provider-mark="anthropic"')).toBeGreaterThan(-1);
    expect(html.indexOf('data-provider-mark="anthropic"')).toBeLessThan(html.indexOf('Opus 5.5'));
    expect(html).toContain('title="Claude / claude-opus-5-5"');
    expect(html).not.toMatch(/>Claude</);
    // A custom endpoint has no logo: nothing stands in for one.
    state.providers = [{ id: 'p', label: 'Mine', kind: 'openai-compat', baseUrl: 'https://llm.example.test/v1' }];
    expect(render()).not.toContain('data-provider-mark');
    state.providers = [];
  });

  it('names the computer in front of the model only once a second computer is connected', () => {
    expect(render()).not.toContain('data-computer-chip');
    state.computers = [{ id: 'ab12cd34', name: 'gomi', color: 0, state: 'online' }];
    try {
      const local = render();
      expect(local).toMatch(/data-computer-chip="here"[^>]*>This (Mac|PC|computer)</);
      expect(local.indexOf('data-computer-chip')).toBeLessThan(local.indexOf('Opus 5.5'));
      const remote = render({ session: { ...session, id: '@ab12cd34:s1', modelId: 'claude-opus-5-5' } as SessionSummary });
      expect(remote).toMatch(/data-computer-chip="ab12cd34"[^>]*>gomi</);
      expect(render({ showComputer: false })).not.toContain('data-computer-chip');
    } finally {
      state.computers = [];
    }
  });

  it('names the computer a synced chat belongs to, and this one on the rest, once another computer has a chat here (#3143)', () => {
    const copy = { ...session, id: 's2', modelId: 'claude-opus-5-5', home: { deviceId: 'dev-laptop', device: 'Laptop' } } as SessionSummary;
    const before = (state as { sessions?: SessionSummary[] }).sessions;
    (state as { sessions?: SessionSummary[] }).sessions = [session as SessionSummary, copy];
    try {
      expect(render({ session: copy })).toMatch(/data-computer-chip="cloud:dev-laptop"[^>]*>Laptop</);
      expect(render()).toMatch(/data-computer-chip="here"[^>]*>This (Mac|PC|computer)</);
      expect(render({ session: copy, showComputer: false })).not.toContain('data-computer-chip');
    } finally {
      (state as { sessions?: SessionSummary[] }).sessions = before;
    }
  });

  it('marks only the selected chat for its background, independently of status', () => {
    for (const patch of [{}, { status: 'input' as const }, { status: 'error' as const }, { isActive: true }]) {
      const html = render(patch);
      expect(html).toContain('agent-chip-chat');
      expect(html.includes('data-agent-active="true"')).toBe('isActive' in patch && patch.isActive === true);
      expect(html).not.toContain('bg-accent-soft');
      expect(html).not.toContain('border-color:');
    }
    expect(render({ status: 'input' })).toContain('var(--attention)');
    expect(render({ isActive: true })).toContain('text-ink font-normal');
    expect(render({ isActive: false })).toContain('text-ink font-normal');
  });
});

describe('workspace card rename', () => {
  const terminal = { id: 't1', title: 'zsh', shell: '/bin/zsh' } as unknown as Parameters<typeof WorkspaceCard>[0]['terminal'];

  it('offers a pencil beside the X on a chat card, not on a terminal', () => {
    const chat = renderToStaticMarkup(
      <WorkspaceCard workspace={null} session={session} terminal={null} status={undefined} isActive={false} now={0} projects={[]} onOpen={() => {}} onClose={() => {}} onRenameStart={() => {}} onRename={() => {}} />,
    );
    expect(chat).toContain('aria-label="Rename Chat"');
    expect(chat.indexOf('aria-label="Rename Chat"')).toBeLessThan(chat.indexOf('aria-label="Archive Chat"'));
    const shell = renderToStaticMarkup(
      <WorkspaceCard workspace={null} session={null} terminal={terminal} status={undefined} isActive={false} now={0} projects={[]} onOpen={() => {}} onClose={() => {}} onRenameStart={() => {}} onRename={() => {}} />,
    );
    expect(shell).not.toContain('aria-label="Rename');
  });

  it('turns the title into a text field while renaming, with no pencil', () => {
    const html = renderToStaticMarkup(
      <WorkspaceCard workspace={null} session={session} terminal={null} status={undefined} isActive={false} now={0} projects={[]} renaming onOpen={() => {}} onClose={() => {}} onRenameStart={() => {}} onRename={() => {}} />,
    );
    expect(html).toMatch(/<input[^>]*aria-label="Chat title"[^>]*value="Chat"/);
    expect(html).not.toContain('aria-label="Rename Chat"');
  });

  it('saves a trimmed new title and nothing else', () => {
    expect(chatRenameTitle('  Login form fix ', 'Chat')).toBe('Login form fix');
    expect(chatRenameTitle(null, 'Chat')).toBeNull();
    expect(chatRenameTitle('   ', 'Chat')).toBeNull();
    expect(chatRenameTitle('Chat', 'Chat')).toBeNull();
  });
});

describe('workspace card PR chip', () => {
  const pr = (number: number, state: 'open' | 'merged' | 'closed', isDraft = false) =>
    ({ url: `https://github.com/o/r/pull/${number}`, owner: 'o', repo: 'r', number, title: `PR ${number}`, state, isDraft });
  const render = (props: Partial<React.ComponentProps<typeof WorkspaceCard>> = {}) => renderToStaticMarkup(
    <WorkspaceCard workspace={null} session={session} terminal={null} status="done" isActive={false} now={0} projects={[]} onOpen={() => {}} onClose={() => {}} {...props} />,
  );
  /** The card's rows as markup, top to bottom: the title row, then each metadata line (rows hold no divs). */
  const lines = (html: string) => html.split('<div ').slice(2);
  const chipLine = (html: string) => lines(html).findIndex((l) => l.includes('data-session-pr-chip'));
  const withPrs = (prs: unknown[]) => { (state.prsBySession as Record<string, unknown>).s1 = prs; };

  it('shows no chip for a chat without PRs', () => {
    withPrs([]);
    expect(render()).not.toContain('data-session-pr-chip');
  });

  it('ends the last line with one chip for the most relevant PR', () => {
    withPrs([pr(7, 'merged'), pr(8, 'open', true)]);
    const html = render();
    expect(html.match(/data-session-pr-chip/g)).toHaveLength(1);
    expect(html).toContain('data-pr-status="draft"');
    expect(html).toContain('>+1<');
    // No branch, provider or sub-agents: the model line is last, and the chip ends it.
    const rows = lines(html);
    expect(chipLine(html)).toBe(rows.length - 1);
    expect(rows[rows.length - 1]).toMatch(/<span class="ml-auto[^"]*"><span[^>]*data-session-pr-chip[^]*<\/span><\/span><\/div><\/div>$/);
  });

  it('moves down to the branch line, then the spawn line, when they are there', () => {
    withPrs([pr(7, 'open')]);
    gitStatus.current = { workspaceId: 'session:s1', repo: true, branch: 'feat/x', dirtyCount: 0, ahead: 0, behind: 0 };
    try {
      let html = render();
      expect(chipLine(html)).toBe(lines(html).length - 1);
      expect(lines(html)[chipLine(html)]).toContain('feat/x');
      html = render({ subAgentCount: 2 });
      expect(chipLine(html)).toBe(lines(html).length - 1);
      expect(lines(html)[chipLine(html)]).toContain('sub-agent');
      expect(lines(html)[chipLine(html)]).not.toContain('feat/x');
    } finally {
      gitStatus.current = null;
    }
  });

  it('rides the title row of a title-only card, in place of the reply time', () => {
    withPrs([pr(7, 'closed')]);
    const replied = { ...session, lastReplyAt: -60_000 } as SessionSummary;
    const html = render({ showMetadata: false, session: replied });
    expect(html).toContain('data-pr-status="closed"');
    expect(chipLine(html)).toBe(0);
    expect(html).not.toContain('min ago');
    withPrs([]);
    expect(render({ showMetadata: false, session: replied })).toContain('1 min ago');
  });
});


describe('independent card details', () => {
  const render = (props: Partial<React.ComponentProps<typeof WorkspaceCard>> = {}) => renderToStaticMarkup(
    <WorkspaceCard workspace={null} session={{ ...session, lastReplyAt: -60_000, activeWatchCount: 1 }} terminal={null} status="idle" isActive={false} now={0} projects={[]} subAgentCount={2} onOpen={() => {}} onClose={() => {}} {...props} />,
  );
  it('can hide each detail without hiding other facts or the title/status', () => {
    state.prsBySession = { s1: [{ url: 'https://github.com/o/r/pull/7', owner: 'o', repo: 'r', number: 7, title: 'PR', state: 'open', isDraft: false }] };
    gitStatus.current = { workspaceId: 'session:s1', repo: true, branch: 'feat/example', ahead: 0, behind: 0 };
    try {
      const facts = { showModel: 'title="m"', showContext: 'Context window:', showPullRequests: 'data-session-pr-chip', showGit: 'feat/example', showSubagents: '2 sub-agents', showUpdated: '1 min ago' };
      for (const [key, marker] of Object.entries(facts)) {
        expect(render()).toContain(marker);
        const html = render({ [key]: false });
        expect(html).not.toContain(marker);
        expect(html).toContain('Archive Chat');
        for (const [other, present] of Object.entries(facts)) if (key !== other) expect(html).toContain(present);
      }
      const titleOnly = render({ showModel: false, showContext: false, showGit: false, showSubagents: false });
      expect(titleOnly.match(/data-session-pr-chip/g)).toHaveLength(1);
      expect(titleOnly).not.toContain('1 min ago');
      expect(render({ showModel: false, showContext: false, showGit: false, showSubagents: false, showPullRequests: false })).toContain('1 min ago');
    } finally { gitStatus.current = null; state.prsBySession = {}; }
  });
});
