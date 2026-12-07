// Synthetic evidence fixture for the Monitors dock's computer switch, with two
// connected computers (one offline). No host, no network; every reading is made up.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../src/renderer/store';
import { MonitorsDock } from '../src/renderer/components/MonitorsDock';
import { DEFAULT_WALL_STATE } from '../src/renderer/commandWall';
import '../src/renderer/styles.css';

const bridge: any = {
  getSystemStats: async () => ({ cpuPct: 31, cpuCores: 32, memUsedMB: 35182, memTotalMB: 49152 }),
  getGpuStats: async () => null,
  updateSettings: async (p: any) => ({ ...useStore.getState().settings, ...p }),
  listSessionSummaries: async () => [],
  listRunners: async () => [],
};
(window as any).nekko = new Proxy(bridge, { get(t, k: string) { if (k in t) return t[k]; if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } });

useStore.setState({
  sessions: [], settingsLoaded: true,
  settings: { providers: [], guardrails: [], workspaces: [], machineIcon: 'desktop', monitors: { cpu: true, memory: true, gpu: true, vram: true } } as any,
  computers: [
    { id: 'studio', name: 'Studio Mac', state: 'online', icon: 'laptop', color: 2, change: true },
    { id: 'render', name: 'Render box', state: 'offline', icon: 'tower', color: 5, change: true },
  ] as any,
} as any);

function Fixture() {
  const [wall, setWall] = React.useState({ ...DEFAULT_WALL_STATE, dock: { ...DEFAULT_WALL_STATE.dock, show: true, simpleShow: true, side: 'right' as const, monitors: { ...DEFAULT_WALL_STATE.dock.monitors, hardware: true }, monitorOrder: ['hardware'] as any, minimized: {} } });
  return <div className="bg-paper" style={{ display: 'flex', justifyContent: 'flex-end', padding: 16, width: 700, minHeight: 520 }}>
    <div data-shot="dock" style={{ display: 'flex', height: 480 }}>
      <MonitorsDock state={wall as any} setState={setWall as any} tasks={[]} running={new Set()} now={Date.now()} sessions={[]} providers={[]} usage={null}
        vitals={{ working: 0, waiting: 0, automations: 0, terminals: 0, tokensToday: 0, spend: '$0', fleet: [] } as any} onOpenChat={() => {}} onOpenModels={() => {}} />
    </div>
  </div>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
