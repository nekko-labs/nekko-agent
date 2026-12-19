import React, { useEffect, useState } from 'react';

const options = [['', 'Recommended'], ['baseline-v1', 'Baseline'], ['compact-v1', 'Compact'], ['failures-v1', 'Failed tests']] as const;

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

export function WorkflowPicker({ value, onChange }: { value: string; onChange: (next: string) => void }) {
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
  return <select data-workflow-picker aria-label="Agent workflow" title={'Agent workflow: ' + (value || 'Recommended')}
    className="h-7 w-32 min-w-0 rounded-md border border-current/15 bg-transparent px-1 text-xs"
    value={value} onChange={e => onChange(e.target.value)}>
    {options.map(([id, label]) => <option value={id} key={id}>{label}</option>)}
    {plugins.map(({ id, label }) => <option key={id} value={id}>{label} · {id}</option>)}
    {value.startsWith('plugin ') && !plugins.some(p => p.id === value) && <option value={value}>Unavailable: {value}</option>}
  </select>;
}
