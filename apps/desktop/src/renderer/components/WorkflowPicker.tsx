import React, { useEffect, useState } from 'react';
import type { AppSettings } from '@nekko-agent/shared';
import { SettingsSection } from './SettingsSection.js';

type Policy = NonNullable<AppSettings['agentWorkflow']>;
const plugin = /^plugin [a-zA-Z0-9._-]+:[a-zA-Z0-9._-]+$/;
const docs = 'https://github.com/nekko-labs/nekko-agent/blob/main/docs/agent-workflows.md';
const flags = [
  ['retry', 'Automatic retries', 'Retry transient failures and empty replies within the agent loop.'],
  ['fit', 'Context fitting', 'Shorten older tool results when nearing the context limit.'],
  ['shortHistory', 'Four-turn history', 'Experimental · Earlier decisions may be lost.'],
] as const;

export function workflowText(p: Policy | undefined, text: string) {
  if (!p || !text.trim() || text.startsWith('@workflow ')) return text;
  const args = [p.retry === false && 'no-retry', p.fit === false && 'no-fit', p.shortHistory && 'history=4'].filter(Boolean);
  const name = p.mode === 'raw' ? 'baseline-v1' : p.mode && plugin.test(p.mode) ? p.mode : args.length ? 'agent-v1 ' + args.join(' ') : '';
  return name ? '@workflow ' + name + '\n' + text : text;
}

export function WorkflowSetting({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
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
  return <SettingsSection id="agent-workflow" title="Workflow" help="Applies to native text chats. A workflow command overrides this for one message.">
    {([['optimized', 'Nekko Optimized', 'Use tools, conversation history and configurable recovery.'],
      ['raw', 'Raw Engine', 'Send just the current text once, without agent tools or history.']] as const).map(([id, name, description]) => (
      <div key={id} className="flex items-start gap-2 py-2" data-workflow={id}>
        <input type="radio" name="agent-workflow" id={'workflow-' + id} checked={mode === id} onChange={() => set({ mode: id })} className="mt-1 accent-accent" />
        <div><label className="cursor-pointer text-sm font-medium" htmlFor={'workflow-' + id}>{name}</label>
          <a className="block text-xs text-ink-soft hover:text-accent hover:underline" href={docs + '#' + id} target="_blank" rel="noreferrer">{description} ↗</a></div>
      </div>))}
    {(recipes.length > 0 || plugin.test(mode)) && <div className="py-2"><p className="quiet-group-label-dense">Plugin workflows</p>
      {recipes.map(r => <label className="quiet-row gap-2" key={r.id}><input type="radio" name="agent-workflow" checked={mode === r.id} onChange={() => set({ mode: r.id })} />{r.label} · {r.id.slice(7)}</label>)}
      {plugin.test(mode) && !recipes.some(r => r.id === mode) && <p>Unavailable: {mode.slice(7)}. Choose another workflow to continue.</p>}
    </div>}
    {mode === 'optimized' && flags.map(([id, label, detail]) => {
      const on = policy[id] ?? id !== 'shortHistory';
      return <label key={id} className="quiet-row flex items-center justify-between gap-2 py-2">
        <span>{label}<span className="block text-xs text-ink-faint">{detail}</span></span>
        <button type="button" role="switch" aria-label={label} aria-checked={on} className="quiet-switch" onClick={() => set({ [id]: !on })} />
      </label>;
    })}
  </SettingsSection>;
}
