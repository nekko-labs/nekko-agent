import React from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../../src/renderer/store';
import { SkillsView } from '../../src/renderer/views/SkillsView';
import '../../src/renderer/styles.css';

// The Skills page's Marketplace with synthetic records only: one install from
// outside the built-in catalog (it carries its own SKILL.md snapshot), one
// built-in install, and the shelves. Nothing reaches a host, daemon or network.
const snapshotInstall = {
  id: 'vaizer-nyaa',
  name: 'nyaa',
  description: 'Council of reviewer cats that reads a pull request and posts one review.',
  author: 'Nekko Labs',
  source: 'vaizer',
  tier: 'nekko-official',
  category: 'Code quality',
  url: 'https://github.com/nekko-labs/vaizer',
  template: 'Use the nyaa skill. Council of reviewer cats that reads a pull request and posts one review.\n\n',
  instructions: 'Convene the council and post one review.',
  markdown: '---\nname: nyaa\n---\n\nConvene the council and post one review.',
};

const installed = [
  { skillId: 'vaizer-nyaa', target: 'nekko-agent', installedAt: 1, skill: snapshotInstall },
  { skillId: 'nekko-agent-review-council', target: 'nekko-agent', installedAt: 2 },
];

// A default shelf as the daily skills index lists it (no Load). In the
// `skills-marketplace-load` scenario it is the state before the index: not loaded yet.
const fresh = (window as unknown as { __shelfMode?: string }).__shelfMode === 'load';
const superpowers = {
  source: { repo: 'obra/superpowers', label: 'Superpowers', path: 'skills' },
  stars: 90,
  license: 'MIT',
  fetchedAt: 1765920000000,
  stale: false,
  state: 'index',
  skills: [
    {
      id: 'gh-obra-superpowers-brainstorm',
      name: 'brainstorm',
      description: 'Plan before code, one step at a time.',
      repo: 'obra/superpowers',
      ref: 'main',
      path: 'skills/brainstorm',
      sourceUrl: 'https://github.com/obra/superpowers/tree/main/skills/brainstorm',
      license: 'MIT',
      files: ['SKILL.md'],
      extraFiles: false,
      stars: 90,
    },
  ],
};
const shelves = fresh
  ? [{ source: superpowers.source, state: 'none', skills: [] }]
  : [superpowers];

const targets = [
  { id: 'nekko-agent', label: 'Nekko Agent', hint: 'Nekko Agent', available: true },
  { id: 'claude', label: 'Claude Code', hint: '~/.claude/skills', available: true, dir: '~/.claude/skills' },
  { id: 'codex', label: 'Codex', hint: '~/.codex/skills', available: false },
];

Object.assign(window, {
  integration: {},
  nekko: new Proxy({
    skillTargets: async () => targets,
    listInstalledSkills: async () => installed,
    listExternalSkills: async () => [],
    listSkillSources: async () => shelves,
    listSessionSummaries: async () => [],
    runningSessions: async () => [],
    pendingInput: async () => ({}),
    getAppInfo: async () => ({ version: '0.10.1004', platform: 'darwin', edition: 'desktop' }),
  } as any, { get(t, k: string) { if (k in t) return t[k]; if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }),
});

function Fixture() {
  React.useLayoutEffect(() => {
    useStore.setState({ view: 'skills', skillsTab: 'market', installedSkills: installed as any, sessions: [], providers: [], terminals: [], workspaces: [], settings: { providers: [], workspaces: [], experimental: {}, agent: {}, ui: {}, updates: {} } } as any);
  }, []);
  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-bg text-ink">
      <SkillsView />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Fixture />);
