import React, { useEffect, useState } from 'react';
import type { AppSettings } from '@nekko-agent/shared';
import { ChoiceList, SettingRow, SettingsSection, type Choice } from './SettingsSection.js';
import { Toggle } from './primitives/Toggle.js';
import { tx, useTexts, msg } from '../texts.js';

type Policy = NonNullable<AppSettings['agentWorkflow']>;
const plugin = /^plugin [a-zA-Z0-9._-]+:[a-zA-Z0-9._-]+$/;
const docs = 'https://github.com/nekko-labs/nekko-agent/blob/main/docs/agent-workflows.md';
const flags = [
  ['retry', msg('Automatic retries'), msg('Retry transient failures and empty replies within the agent loop.')],
  ['fit', msg('Context fitting'), msg('Shorten older tool results when nearing the context limit.')],
  ['shortHistory', msg('Four-turn history'), 'Experimental · Earlier decisions may be lost.'],
] as const;

export function workflowText(p: Policy | undefined, text: string) {
  if (!p || !text.trim() || text.startsWith('@workflow ')) return text;
  const args = [p.retry === false && 'no-retry', p.fit === false && 'no-fit', p.shortHistory && 'history=4'].filter(Boolean);
  const name = p.mode === 'raw' ? 'baseline-v1' : p.mode && plugin.test(p.mode) ? p.mode : args.length ? 'agent-v1 ' + args.join(' ') : '';
  return name ? '@workflow ' + name + '\n' + text : text;
}

export function WorkflowSetting({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  useTexts();
  const policy = settings.agentWorkflow ?? {};
  const mode = policy.mode ?? 'optimized';
  const set = (patch: Policy) => update({ agentWorkflow: { ...policy, ...patch } });
  const [recipes, setRecipes] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    let live = true;
    window.nekko?.pluginContributions?.().then(({ items }) => {
      if (live) setRecipes(items.flatMap(({ kind, id, detail, label }) => {
        const text = (detail as { text?: unknown } | null)?.text;
        return kind === 'savedPrompt' && typeof text === 'string' && /^@workflow [^\r\n]+$/.test(text.trim()) && plugin.test('plugin ' + id)
          ? [{ id: 'plugin ' + id, label: label || id }] : [];
      }));
    }).catch(() => setRecipes([]));
    return () => { live = false; };
  }, []);
  const items: Choice<string>[] = [
    { value: 'optimized', label: 'Nekko Optimized', detail: tx('Use tools, conversation history and configurable recovery.') },
    { value: 'raw', label: 'Raw Engine', detail: tx('Send just the current text once, without agent tools or history.') },
    ...recipes.map((r) => ({ value: r.id, label: r.label, detail: r.id.slice(7) })),
  ];
  return <SettingsSection id="agent-workflow" title={tx('Workflow')} help={tx('Applies to native text chats. A workflow command overrides this for one message.')}
    actions={<a className="text-xs text-accent hover:underline" href={docs} target="_blank" rel="noreferrer">{tx('Read more')}</a>}>
    <ChoiceList label={tx('Workflow')} value={mode} onChange={(id) => set({ mode: id as Policy['mode'] })} items={items} />
    {plugin.test(mode) && !recipes.some(r => r.id === mode) && <p className="text-xs text-warning-text">{tx('Unavailable: {name}. Choose another workflow to continue.', { name: mode.slice(7) })}</p>}
    {mode === 'optimized' && flags.map(([id, label, detail]) => (
      <SettingRow key={id} title={tx(label)} detail={tx(detail)} control={<Toggle label={tx(label)} value={policy[id] ?? id !== 'shortHistory'} onChange={(on) => set({ [id]: on })} />} />
    ))}
  </SettingsSection>;
}
