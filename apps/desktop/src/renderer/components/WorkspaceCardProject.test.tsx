import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { SessionSummary, WorkspaceFolder } from '@nekko-agent/shared';

const state: Record<string, unknown> = {
  providers: [], models: [], prsBySession: {}, sessionCtxEstimate: {}, computers: [] as unknown[], computerCatalogs: {}, sessions: [], settings: null,
};
vi.mock('../store.js', () => ({ useStore: Object.assign((pick: (s: typeof state) => unknown) => pick(state), { getState: () => state }), isDraftChat: () => false }));
vi.mock('../useGitStatus.js', () => ({ useGitStatus: () => null }));
vi.mock('../compactionStatus.js', () => ({ useCompactionStore: () => false }));
const icon: { current: unknown } = { current: null };
vi.mock('../useProjectIcon.js', () => ({ useProjectIcon: () => icon.current }));
import { WorkspaceCard } from './WorkspaceCard.js';

const project: WorkspaceFolder = { id: 'w1', name: 'getsu', path: '/code/getsu', addedAt: 0, repo: { provider: 'github', fullName: 'nekko-labs/getsu' } };
const base = { id: 's1', title: 'Chat', firstUserText: 'Refactor the parser', modelId: 'm', providerId: 'p', transcriptTokens: 0, messageCount: 2, exchangeCount: 1, stalled: false, recentTurns: [], prUrls: [], imageCount: 0, createdAt: 0, workspaceId: 'w1' };
const render = (patch: Partial<SessionSummary> = {}, props: Partial<React.ComponentProps<typeof WorkspaceCard>> = {}) => renderToStaticMarkup(
  <WorkspaceCard workspace={null} session={{ ...base, ...patch } as unknown as SessionSummary} terminal={null} status="done" isActive={false} now={0} projects={[project]} onOpen={() => {}} onClose={() => {}} {...props} />,
);

describe('the project avatar on an agent row', () => {
  it('draws a pattern and the first letter before the title when the repo has no icon', () => {
    icon.current = null;
    const html = render();
    expect(html).toContain('aria-label="Project: getsu"');
    expect(html).toMatch(/data-project-pattern="\d"/);
    expect(html).toContain('>G</text>');
    expect(html.indexOf('data-project-avatar')).toBeLessThan(html.indexOf('>Chat<'));
  });
  it('shows the repo\'s own icon when it has one', () => {
    icon.current = { dataUrl: 'data:image/png;base64,AAAA', file: 'public/favicon.png' };
    const html = render();
    expect(html).toContain('data-project-icon="public/favicon.png"');
    expect(html).not.toContain('data-project-pattern');
    icon.current = null;
  });
  it('draws the repository a chat keeps, even one synced from another computer', () => {
    const chatProject = { name: 'hypergate', workspaceId: 'ws_elsewhere', icon: { dataUrl: 'data:image/svg+xml;base64,AAAA', file: 'apps/web/public/favicon.svg' }, fromTitle: true };
    const html = render({ workspaceId: 'ws_elsewhere', home: { deviceId: 'd', device: 'gomi' }, chatProject } as Partial<SessionSummary>);
    expect(html).toContain('aria-label="Project: hypergate"');
    expect(html).toContain('data-project-icon="apps/web/public/favicon.svg"');
  });
  it('uses a coding glyph where the group already names the project or no repository is known', () => {
    for (const html of [render({}, { showProjectAvatar: false }), render({ workspaceId: undefined }), render({}, { projects: [{ ...project, name: 'code', repo: undefined }] })]) {
      expect(html).not.toContain('data-project-avatar');
      expect(html).toContain('data-chat-intent="coding"');
    }
  });
  it('does not require coding keywords for a verified checkout, or confuse a generic root with one', () => {
    const chatProject = { name: 'nekko-agent', workspaceId: null, icon: null, fromRequest: true };
    expect(render({ firstUserText: 'Nekko Agent\nWhere are my chats?', chatProject })).toContain('Project: nekko-agent');
    for (const name of ['code', 'Projects']) {
      expect(render({ chatProject: { ...chatProject, name } }, { projects: [] })).not.toContain('data-project-avatar');
    }
  });
  it('recovers an unambiguous synced heading or PR only from the same source computer', () => {
    const home = { deviceId: 'mac', device: 'Laptop' };
    const chatProject = { name: 'nekko-agent', workspaceId: null, projectKey: 'repo:github:labs/nekko-agent', icon: { dataUrl: 'data:image/png;base64,AAAA', file: 'icon.png' } };
    const source = { home, chatProject };
    const request = { home, firstUserText: 'Nekko Agent\nWhy is this blank?', title: 'Missing avatars' };
    try {
      state.sessions = [source];
      expect(render(request)).toContain('data-project-icon="icon.png"');
      expect(render({ home, prUrls: ['https://github.com/labs/nekko-agent/pull/7'] })).toContain('Project: nekko-agent');
      expect(render({ ...request, firstUserText: 'We talked about Nekko Agent' })).not.toContain('data-project-avatar');
      expect(render({ ...request, home: { ...home, deviceId: 'other' } })).not.toContain('data-project-avatar');
      state.sessions = [source, { home, chatProject: { ...chatProject, projectKey: 'repo:github:other/nekko-agent' } }];
      expect(render(request)).not.toContain('data-project-avatar');
    } finally { state.sessions = []; }
  });
  it('wears the incognito hat in place of the project or chat icon', () => {
    const html = render({ incognito: true });
    expect(html).toContain('aria-label="Incognito chat"');
    expect(html).not.toContain('data-project-avatar');
    expect(html).not.toContain('data-chat-intent="coding"');
  });
  it('shows the conversation glyph even with a repo attached or a project cached from a previous version', () => {
    const html = render({ firstUserText: 'Compare flights to Osaka', chatProject: { name: 'getsu', workspaceId: 'w1', nested: false, icon: null, repo: project.repo } });
    expect(html).toContain('data-chat-intent="conversation"');
    expect(html).not.toContain('data-project-avatar');
  });
});

describe('the profile mark on an agent row', () => {
  const profiles = [
    { id: 'p_personal', name: 'Personal', color: 0, icon: { kind: 'cat', id: 'x' }, createdAt: 0 },
    { id: 'p_work', name: 'Work', color: 2, icon: { kind: 'cat', id: 'x' }, createdAt: 1 },
  ];
  it('leads the second line, before the computer and model, once profiles are on', () => {
    state.settings = { experimental: { profiles: true }, profiles };
    try {
      const html = render({ profileId: 'p_work' });
      const second = html.split('<div ').slice(2)[1];
      expect(second).toContain('data-profile-mark="p_work"');
      expect(second.indexOf('data-profile-mark')).toBeLessThan(second.indexOf('>m<'));
    } finally { state.settings = null; }
  });
  it('is absent with profiles off', () => {
    expect(render({ profileId: 'p_work' })).not.toContain('data-profile-mark');
  });
});
