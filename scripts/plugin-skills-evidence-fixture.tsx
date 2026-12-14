import React from 'react';
import { createRoot } from 'react-dom/client';
import type { SkillDef } from '@nekko-agent/shared';
import { useStore } from '../apps/desktop/src/renderer/store';
import { SkillsView } from '../apps/desktop/src/renderer/views/SkillsView';
import '../apps/desktop/src/renderer/styles.css';

// No engine: skills:external as nekkod lists it with one Nekko plugin on (#4328) and one Claude Code skill.
const flow = (name: string, detail: string) => ({
  nodes: [
    { id: 't', kind: 'trigger' as const, label: `/${name}`, detail: 'Skill invoked' },
    { id: 'agent', kind: 'agent' as const, label: 'Follow SKILL.md', detail },
    { id: 'out', kind: 'output' as const, label: 'Deliverable' },
  ],
  edges: [{ from: 't', to: 'agent' }, { from: 'agent', to: 'out' }],
});
const dir = '/Users/you/Library/Application Support/Nekko Agent/plugins/com.example.kit/1.2.0/skills';
const external: SkillDef[] = [
  { id: 'com.example.kit:review', name: 'kit:review', description: 'Review the change and list what to fix', template: 'x', category: 'Imported',
    origin: { tool: 'nekko-plugin', scope: 'user', dir: `${dir}/review`, plugin: 'com.example.kit', pluginName: 'Review kit', version: '1.2.0', kind: 'skill' }, workflow: flow('kit:review', 'From the Review kit plugin') },
  { id: 'com.example.kit:release-notes', name: 'kit:release-notes', description: 'Write release notes from merged pull requests', template: 'x', category: 'Imported',
    origin: { tool: 'nekko-plugin', scope: 'user', dir: `${dir}/release-notes`, plugin: 'com.example.kit', pluginName: 'Review kit', version: '1.2.0', kind: 'skill' }, workflow: flow('kit:release-notes', 'From the Review kit plugin') },
  { id: 'external:claude:user:pdf', name: 'pdf', description: 'Read and fill PDF forms', template: 'x', category: 'Imported',
    origin: { tool: 'claude', scope: 'user', dir: '/Users/you/.claude/skills/pdf' }, workflow: flow('pdf', 'Instructions from the skill file') },
];
Object.assign(window, {
  nekko: new Proxy({}, { get: (_t, k: string) => (k === 'listExternalSkills' ? () => Promise.resolve(external) : k === 'listInstalledSkills' ? () => Promise.resolve([]) : k.startsWith('on') ? () => () => {} : () => Promise.resolve(null)) }),
});
try { localStorage.clear(); } catch {}
useStore.setState({ pushToast: () => {}, settings: { pageIntros: { skills: true } }, installedSkillDefs: external, externalSkillDefs: external, installedSkills: [] } as any);

createRoot(document.getElementById('root')!).render(<main className="bg-paper text-ink" style={{ height: '100vh' }}><SkillsView /></main>);
