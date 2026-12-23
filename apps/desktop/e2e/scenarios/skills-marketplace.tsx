import React from 'react';
import { createRoot } from 'react-dom/client';
import {
  remoteToMarketSkill, type InstalledSkillRecord, type InstallTarget,
  type MarketplaceSkill, type RemoteSkill, type SkillFetchResult, type SkillPreview,
} from '@nekko-agent/shared';
import { useStore } from '../../src/renderer/store';
import { PluginsView } from '../../src/renderer/views/PluginsView';
import '../../src/renderer/styles.css';

// A saved install snapshot, the shelves, and a separate GitHub skill for Link
// preview and install. Nothing reaches a host, daemon or network.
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

const installed: InstalledSkillRecord[] = [
  { skillId: 'vaizer-nyaa', target: 'nekko-agent', installedAt: 1, skill: snapshotInstall },
];

// A default shelf as the daily skills index lists it (no Load). In the
// `skills-marketplace-load` scenario it is the state before the index: not loaded yet.
const fresh = (window as unknown as { __shelfMode?: string }).__shelfMode === 'load';
const nekkoShelf = {
  source: { repo: 'nekko-labs/vaizer', label: 'Nekko Labs', path: 'plugins/vaizer/skills' },
  stars: 90,
  license: 'MIT',
  fetchedAt: 1765920000000,
  stale: false,
  state: 'index',
  skills: [
    {
      id: 'gh-nekko-labs-vaizer-brainstorm',
      name: 'brainstorm',
      description: 'Plan before code, one step at a time.',
      repo: 'nekko-labs/vaizer',
      ref: 'main',
      path: 'skills/brainstorm',
      sourceUrl: 'https://github.com/nekko-labs/vaizer/tree/main/plugins/vaizer/skills/brainstorm',
      license: 'MIT',
      files: ['SKILL.md'],
      extraFiles: false,
      stars: 90,
    },
  ],
};
const shelves = fresh
  ? [{ source: nekkoShelf.source, state: 'none', skills: [] }]
  : [nekkoShelf];

const targets = [
  { id: 'nekko-agent', label: 'Nekko Agent', hint: 'Nekko Agent', available: true },
  { id: 'claude', label: 'Claude Code', hint: '~/.claude/skills', available: true, dir: '~/.claude/skills' },
  { id: 'codex', label: 'Codex', hint: '~/.codex/skills', available: false },
];

const linkedSkill: RemoteSkill = {
  id: 'gh-example-marketplace-fixture-release-notes',
  name: 'release-notes',
  description: 'Summarize a release from its changelog.',
  repo: 'example/marketplace-fixture',
  ref: 'main',
  path: 'skills/release-notes',
  sourceUrl: 'https://github.com/example/marketplace-fixture/tree/main/skills/release-notes',
  license: 'MIT',
  files: ['SKILL.md'],
};
const linkedMarkdown = '---\nname: release-notes\n---\n\nSummarize the changelog in three bullets.';

Object.assign(window, {
  integration: {},
  nekko: new Proxy({
    skillTargets: async () => targets,
    listInstalledSkills: async () => [...installed],
    listExternalSkills: async () => [],
    listSkillSources: async () => shelves,
    previewSkillUrl: async (url: string): Promise<SkillPreview> => url === linkedSkill.sourceUrl
      ? { ok: true, repo: linkedSkill.repo, skills: [linkedSkill] }
      : { ok: false, message: 'Unexpected link in Marketplace fixture.', skills: [] },
    fetchRemoteSkill: async (skill: RemoteSkill): Promise<SkillFetchResult> => skill.id === linkedSkill.id
      && skill.repo === linkedSkill.repo && skill.ref === linkedSkill.ref && skill.path === linkedSkill.path
      ? { ok: true, skill: remoteToMarketSkill(linkedSkill, linkedMarkdown) }
      : { ok: false, message: 'Unexpected GitHub skill in Marketplace fixture.' },
    installSkill: async (id: string, target: InstallTarget, skill?: MarketplaceSkill) => {
      if (id !== linkedSkill.id || target !== 'nekko-agent' || skill?.markdown !== linkedMarkdown) {
        return { ok: false, message: 'Expected the linked skill and its SKILL.md to be installed to Nekko Agent.' };
      }
      installed.push({ skillId: id, target, installedAt: 2, skill });
      return { ok: true };
    },
    listSessionSummaries: async () => [],
    runningSessions: async () => [],
    pendingInput: async () => ({}),
    getAppInfo: async () => ({ version: '0.10.1004', platform: 'darwin', edition: 'desktop' }),
  } as any, { get(t, k: string) { if (k in t) return t[k]; if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }),
});

function Fixture() {
  React.useLayoutEffect(() => {
    useStore.setState({ view: 'plugins', pluginSection: 'skills', skillsTab: 'market', installedSkills: installed as any, sessions: [], providers: [], terminals: [], workspaces: [], settings: { providers: [], workspaces: [], experimental: {}, agent: {}, ui: {}, updates: {} } } as any);
  }, []);
  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-bg text-ink">
      <PluginsView />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Fixture />);
