import { CompassIcon } from '../icons.js';
import React, { useEffect, useState } from 'react';

const options = [['', 'Nekko Optimized'], ['baseline-v1', 'Baseline'], ['compact-v1', 'Compact'], ['failures-v1', 'Failed tests']] as const;

function valid(value: string) {
  return options.some(([id]) => id === value) || /^plugin [a-zA-Z0-9._-]+:[a-zA-Z0-9._-]+$/.test(value);
}

export function workflowText(value: string, text: string) {
  return valid(value) && value && text.trim() && !text.startsWith('@workflow ') ? '@workflow ' + value + '\n' + text : text;
}

export function useWorkflow(id: string, incognito: boolean) {
  const key = 'nekko.chatWorkflow.' + id;
  const [choice, setChoice] = useState<{ key: string; value: string; incognito: boolean }>();
  let value = '';
  if (choice?.key === key && choice.incognito === incognito) value = choice.value;
  else if (!incognito) {
    try { value = localStorage.getItem(key) ?? ''; } catch { /* restricted storage */ }
  }
  return { value: valid(value) ? value : '', onChange(next: string) {
    if (!valid(next)) return;
    setChoice({ key, value: next, incognito });
    if (!incognito) {
      try {
        if (next) localStorage.setItem(key, next);
        else localStorage.removeItem(key);
      } catch { /* in-memory choice only */ }
    }
  } };
}

// Keep selection in the sending pane even when its configuration portal closes.
export const WorkflowContext = React.createContext<ReturnType<typeof useWorkflow> | null>(null);

export function WorkflowSetting() {
  const workflow = React.useContext(WorkflowContext);
  if (!workflow) return null;
  return (
    <label className="mode-row is-stacked">
      <span className="mode-ic"><CompassIcon /></span>
      <span className="mode-t min-w-0 flex-1">Workflow</span>
      <WorkflowPicker {...workflow} />
    </label>
  );
}

function WorkflowPicker({ value, onChange }: ReturnType<typeof useWorkflow>) {
  const [plugins, setPlugins] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    let live = true;
    window.nekko.pluginContributions?.().then(({ items }) => {
      if (!live) return;
      setPlugins(items.flatMap(({ id, label, kind, detail }) => {
        const text = (detail as { text?: unknown } | null)?.text;
        return kind === 'savedPrompt' && typeof text === 'string' && /^@workflow [^\r\n]+$/.test(text.trim()) && valid('plugin ' + id)
          ? [{ id: 'plugin ' + id, label: label || id }] : [];
      }));
    }).catch(() => { /* built-ins remain usable */ });
    return () => { live = false; };
  }, []);
  return <select data-workflow-picker aria-label="Agent workflow" title={'Agent workflow: ' + (options.find(([id]) => id === value)?.[1] ?? value)}
    className="quiet-field min-w-0 max-w-full cursor-pointer text-xs"
    value={value} onChange={e => onChange(e.target.value)}>
    {options.map(([id, label]) => <option value={id} key={id}>{label}</option>)}
    {plugins.map(({ id, label }) => <option key={id} value={id}>{label} · {id}</option>)}
    {value.startsWith('plugin ') && !plugins.some(p => p.id === value) && <option value={value}>Unavailable: {value}</option>}
  </select>;
}
