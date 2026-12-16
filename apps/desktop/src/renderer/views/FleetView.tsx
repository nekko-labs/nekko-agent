import React, { useEffect, useState } from 'react';
import { openSettingsPage } from '../settingsPage.js';
import { FleetColorIcon } from '../navIcons.js';
import { useStore } from '../store.js';
import { dispatch, estimate, here, loaded, tiers, writable, type Host, type Preference, type Tier } from './fleetRouting.js';

export function FleetView() {
  const profile = useStore(s => s.settings?.activeProfileId ?? 'default');
  return <FleetComposer key={profile} storageKey={'fleet-routing:' + profile} />;
}

function FleetComposer({ storageKey }: { storageKey: string }) {
  const computers = useStore(s => s.computers);
  const [hosts, setHosts] = useState<Host[]>([]);
  const [models, setModels] = useState<Record<string, string[]>>({});
  const [preference, setPreference] = useState<Preference>(() => {
    const saved = localStorage.getItem(storageKey);
    return saved === 'Dedicated' || saved === 'Personal' ? saved : 'Balanced';
  });
  const [text, setText] = useState('');
  const [effort, setEffort] = useState<Tier | 'Auto'>('Auto');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [refresh, setRefresh] = useState(0);
  const pool = [{ id: here, name: 'This computer' }, ...computers.filter(writable)];
  const ids = pool.map(c => c.id).join(',');
  useEffect(() => {
    let live = true;
    for (const id of ids.split(',')) {
      void loaded(window.nekko, id).then(list => {
        if (live) setModels(prev => ({ ...prev, [id]: list }));
      });
    }
    return () => { live = false; };
  }, [ids, refresh]);

  async function send() {
    setBusy(true);
    setMessage('Checking availability…');
    try {
      const result = await dispatch(window.nekko, hosts, text, effort === 'Auto' ? estimate(text) : effort, preference);
      setText('');
      setMessage('Sent to ' + result.host.name);
      const store = useStore.getState();
      await store.refreshSessions().catch(() => {});
      store.focusChatOnWall(result.sessionId, { keepLayout: true });
    } catch (error) { setMessage(String(error)); } finally { setBusy(false); }
  }

  return <div className="h-full overflow-y-auto">
    <fieldset disabled={busy} className="mx-auto flex min-w-0 max-w-2xl flex-col gap-3 px-5 py-8 text-sm">
      <h1 className="view-title flex items-center gap-2"><FleetColorIcon className="h-6 w-6" /> Fleet</h1>
      <textarea aria-label="Fleet prompt" className="input w-full" rows={4} placeholder="Start a new chat on an available computer" value={text} onChange={e => setText(e.target.value)} />
      <div className="flex flex-wrap items-center gap-2">
        <select className="input" aria-label="Effort" value={effort} onChange={e => setEffort(e.target.value as typeof effort)}>
          <option value="Auto">Auto · {estimate(text)}</option>{tiers.map(t => <option key={t}>{t}</option>)}
        </select>
        <button className="btn btn-primary ml-auto" disabled={!text.trim() || !hosts.some(h => h.model)} onClick={send}>Send to Fleet</button>
      </div>
      {message && <p role="status">{message}</p>}
      <label>Routing <select aria-label="Routing" className="input" value={preference} onChange={e => {
        setPreference(e.target.value as Preference);
        localStorage.setItem(storageKey, e.target.value);
      }}>
        <option value="Balanced">Balanced (recommended)</option><option value="Dedicated">Favor dedicated</option><option value="Personal">Favor personal</option>
      </select></label>
      <p className="text-ink-soft">{preference === 'Balanced' ? 'Match effort to capacity and save stronger computers for heavy work.' : 'Favoring one group can create a bottleneck. Balanced spreads work by effort.'}</p>
      <div className="flex items-center justify-between"><h2 className="font-semibold">Computers</h2><button className="btn btn-ghost" onClick={() => setRefresh(r => r + 1)}>Refresh models</button></div>
      <p className="text-ink-soft">Choose a loaded Model Server model to include a computer for this visit. Set the largest task it can handle. Chats use that computer’s tools and files, not your current folder.</p>
      {pool.map(({ id, name }) => {
        const h = hosts.find(item => item.id === id) ?? { id, name, model: '', tier: 'Standard', dedicated: false };
        const update = (patch: Partial<Host>) => setHosts(prev => [...prev.filter(item => item.id !== id), { ...h, ...patch }]);
        return <div className="flex flex-wrap items-center gap-2 border-t border-line py-2" key={id}>
          <strong className="w-full break-words">{name}</strong>
          <select aria-label={name + ' model'} className="input min-w-0 flex-1" value={h.model} onChange={e => update({ model: e.target.value })}>
            <option value="">{!models[id] ? 'Checking…' : models[id].length ? 'Not included' : 'No loaded models'}</option>
            {h.model && !models[id]?.includes(h.model) && <option disabled value={h.model}>Unavailable</option>}
            {models[id]?.map(m => <option key={m}>{m}</option>)}
          </select>
          <select aria-label={name + ' capacity'} className="input" value={h.tier} onChange={e => update({ tier: e.target.value as Tier })}>{tiers.map(t => <option key={t}>{t}</option>)}</select>
          <label><input type="checkbox" checked={h.dedicated} onChange={e => update({ dedicated: e.target.checked })} /> Dedicated</label>
        </div>;
      })}
      <button className="btn btn-ghost self-start" onClick={() => openSettingsPage('phone')}>Manage computers</button>
    </fieldset>
  </div>;
}
