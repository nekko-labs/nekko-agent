// The resource chip in the title bar, over a synthetic host (no daemon, no network).
// Built against an older revision it draws what that revision had instead: the
// chat's hardware strip and the chip floating bottom-right.
const MB = 1024 ** 2;
const GB = 1024 ** 3;
const processes = {
  at: 0,
  view: {
    window: { bytes: 1.7 * GB, cpu: 0.4, count: 5 },
    service: { bytes: 440 * MB, cpu: 0.1, count: 2, processes: [{ pid: 20, name: 'nekkod', bytes: 380 * MB, cpu: 0.1, root: false }] },
    groups: [
      { owner: { kind: 'chat', sessionId: 'chat-a' }, app: 'Claude Code', bytes: 1.4 * GB, cpu: 12, count: 4, processes: [{ pid: 31, name: 'claude', bytes: 1.4 * GB, cpu: 12, root: true }] },
      { owner: { kind: 'chat', sessionId: 'chat-b' }, app: 'Codex', bytes: 600 * MB, cpu: 3, count: 2, processes: [{ pid: 41, name: 'codex', bytes: 600 * MB, cpu: 3, root: true }] },
      { owner: { kind: 'chat', sessionId: 'chat-c' }, bytes: 300 * MB, cpu: 1, count: 1, processes: [{ pid: 51, name: 'node', bytes: 300 * MB, cpu: 1, root: true }] },
      { owner: { kind: 'model', modelId: 'qwen' }, bytes: 18 * GB, cpu: 0, gpu: 41, count: 1, processes: [{ pid: 60, name: 'llama-server', bytes: 18 * GB, cpu: 0, gpu: 41, root: true }] },
    ],
  },
};
const engine = { running: true, resident: [{ id: 'qwen', loadedOn: 'gpu', contextLength: 32768, vramBytes: 18 * GB }], loading: [], log: [], install: { binPath: '/x' } };
let theme = 'dark';
const settings = () => ({ theme, showTips: false });
(window as any).nekkoChrome = { platform: 'win32', titleBarHeight: 38, setTitleBarOverlay: () => {}, onPageReloading: () => {} };
(window as any).nekko = new Proxy({
  getSettings: async () => settings(),
  updateSettings: async (patch: any) => ({ ...settings(), ...patch }),
  appInfo: async () => ({ version: '0.16.1042', edition: 'desktop', isPackaged: true }),
  getSystemStats: async () => ({ cpuPct: 42, cpuCores: 16, cpuModel: 'AMD Ryzen 9 7950X', memUsedMB: 49152, memTotalMB: 65536, temps: { gpuC: 34 } }),
  getGpuStats: async () => ({ source: 'nvidia-smi', usedMB: 22800, totalMB: 24576, unified: false, devices: [{ name: 'NVIDIA GeForce RTX 4090', utilizationPct: 5, memoryUsedMB: 22800, memoryTotalMB: 24576, memoryFreeMB: 1776, temperatureC: 34 }] }),
  processesList: async () => processes,
  engineStatus: async () => engine,
  engineModels: async () => [{ id: 'qwen', name: 'Qwen3 32B', modality: 'chat' }],
  listTasks: async () => [],
  simulatorsState: async () => null,
  backgroundState: async () => null,
}, { get(t: any, k: string) { if (k in t) return t[k]; if (k.startsWith('on')) return () => () => {}; return async () => []; } });

Promise.all([
  import('react'), import('react-dom/client'), import('../src/renderer/store'),
  import('../src/renderer/components/TitleBar'), import('../src/renderer/components/UpdateBanner'),
  import('../src/renderer/components/ResourceMonitor'), import('../src/renderer/components/ModeViews'),
]).then(async ([React, { createRoot }, { useStore }, { TitleBar }, { UpdateProvider }, RM, MV]) => {
  await import('@fontsource-variable/geist');
  await import('@fontsource-variable/geist-mono');
  await import('../src/renderer/styles.css');
  // The Running rows' styles; the app loads them with the Agents dock.
  await import('../src/renderer/components/monitorsDock.css');
  // Only the older revision has the strip; there the chip floated on every page.
  const Strip = (MV as any).HardwareStrip as React.ComponentType | undefined;
  const before = Boolean(Strip);
  useStore.setState({ view: 'settings', settings: settings(), settingsLoaded: true, onboardingOpen: false, sessions: [{ id: 'chat-a', title: 'Fix the sign-in redirect' }], computers: [] } as any);
  useStore.getState().applyTheme();
  const h = React.createElement;
  const root = createRoot(document.getElementById('root')!);
  root.render(h(UpdateProvider, null, h('div', { style: { height: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--paper)', color: 'var(--ink)' } },
    h(TitleBar),
    h('section', { 'data-shot': 'chat', style: { margin: '0 16px', flex: 1, display: 'flex', flexDirection: 'column', border: '1px solid var(--line)', borderRadius: 12, background: 'var(--surface)', overflow: 'hidden' } },
      h('div', { style: { padding: '10px 16px', fontWeight: 600, borderBottom: '1px solid var(--line)' } }, 'Fix the sign-in redirect'),
      Strip ? h(Strip) : null,
      h('div', { style: { padding: 16, color: 'var(--ink-faint)', fontSize: 13 } }, 'After signing in, people land on the home page. Send them back to the page they were on.'),
    ),
    before ? h(RM.ResourceHud) : null,
  )));
  (window as any).hudFixture = {
    before,
    theme: (value: string) => { theme = value; useStore.setState({ settings: settings() } as any); useStore.getState().applyTheme(); },
  };
});
