import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { getAgentApp, type AppSettings } from '@nekko-agent/shared';
import { useStore } from '../apps/desktop/src/renderer/store';
import { InternetRecoverySetting } from '../apps/desktop/src/renderer/views/SettingsView';
import { AgentAppRow } from '../apps/desktop/src/renderer/components/agentapps/AgentApps';
import { agentAppRowPlan } from '../apps/desktop/src/renderer/components/agentapps/agentAppRows';
import { Group } from '../apps/desktop/src/renderer/components/primitives/index';
import '../apps/desktop/src/renderer/styles.css';

// No backend: every bridge call resolves to nothing.
Object.assign(window, {
  nekko: new Proxy({}, { get: (_t, k: string) => (k.startsWith('on') ? () => () => {} : () => Promise.resolve(null)) }),
});
try { localStorage.clear(); } catch {}
useStore.setState({ pushToast: () => {} } as any);

const rows: Array<{ id: string; installed: boolean; version?: string; local: boolean | null }> = [
  { id: 'opencode', installed: true, version: '0.9.1', local: true },
  { id: 'qwen-code', installed: true, version: '0.4.0', local: false },
  { id: 'codex', installed: false, local: null },
];

function Fixture() {
  const [settings, setSettings] = useState({ autoResumeOnInternetRestore: true } as unknown as AppSettings);
  const [local, setLocal] = useState<Record<string, boolean>>({ opencode: true, 'qwen-code': false });
  return (
    <main className="bg-paper" style={{ minHeight: '100vh', padding: 24 }}>
      <div className="mx-auto flex flex-col gap-10" style={{ maxWidth: 760 }}>
        <section data-evidence="settings">
          <InternetRecoverySetting settings={settings} update={(p) => setSettings((s) => ({ ...s, ...p }))} />
        </section>
        <section data-evidence="agent-apps">
          <Group>
            {rows.map((r) => {
              const app = getAgentApp(r.id)!;
              const plan = agentAppRowPlan(app, { id: r.id, installed: r.installed, version: r.version ?? null }, { platform: 'MacIntel', hasWriter: true });
              return (
                <AgentAppRow key={r.id} app={app} plan={plan}
                  localModel={r.local === null ? null : local[r.id] ?? false}
                  onLocalModel={(on) => setLocal((l) => ({ ...l, [r.id]: on }))} />
              );
            })}
          </Group>
        </section>
      </div>
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
