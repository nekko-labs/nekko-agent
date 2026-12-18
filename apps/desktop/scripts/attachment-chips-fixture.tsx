// The composer's file chips for one chat, with synthetic files and models; no host or provider calls.
const now = Date.now();
const providers: any[] = [
  { id: 'local', kind: 'openai-compatible', enabled: true, label: 'Nekko engine', baseUrl: 'http://localhost:1234' },
  { id: 'claude', kind: 'claude-code', enabled: true, label: 'Claude subscription', auth: 'subscription' },
];
const catalogs: Record<string, any[]> = {
  local: [{ id: 'qwen3-8b', providerId: 'local', name: 'Qwen3 8B', contextLength: 32768, details: { inputModalities: 'text' } }],
  claude: [{ id: 'claude-opus-5-5', providerId: 'claude', name: 'Claude Opus 5.5', contextLength: 200000 }],
};
const claude = location.hash === '#claude';
// OCR: #local has the files already and offers it on a line, #ask drops them and is asked, #always drops them with the choice saved,
// #installing downloads it, #installed has read the files, #system is its row in Models.
const ocr: any = { installed: location.hash === '#installed', installing: location.hash === '#installing', progress: location.hash === '#installing' ? 0.42 : 0, bytes: 1_016_830_848 };
const calls: string[] = [];
const files: Record<string, any> = {
  'C:/files/見積書.pdf': { state: 'text', pages: 2 },
  'C:/files/receipt-scan.pdf': { state: 'scan', pages: 1 },
  'C:/files/notes.md': null,
  'C:/files/photo.jpg': null,
  'C:/files/setup.exe': null,
};
const record: any = { id: 'chips', title: 'Attached files', createdAt: now, updatedAt: now, providerId: claude ? 'claude' : 'local', modelId: claude ? 'claude-opus-5-5' : 'qwen3-8b', mode: 'agent', messages: [], attachedPaths: ['#ask', '#always'].includes(location.hash) ? [] : Object.keys(files), queuedPrompts: [] };
const settings: any = { providers, defaultProviderId: record.providerId, defaultModelId: record.modelId, workspaceFolders: [], workspaces: [], theme: 'dark', experimental: {}, agent: {}, ui: { onboarded: true }, onboarded: true, installForFiles: location.hash === '#always' };
const bridge: any = {
  getSettings: async () => settings, updateSettings: async (patch: any) => Object.assign(settings, patch),
  listProviders: async () => providers, listModels: async (id: string) => catalogs[id] ?? [],
  getSession: async () => record, setSessionOptions: async (_: string, patch: any) => Object.assign(record, patch),
  pathForFile: (file: File) => `C:/files/${file.name}`,
  inspectAttachment: async (path: string) => files[path],
  ocrStatus: async () => ({ ...ocr }),
  ocrInstall: async (opts?: any) => { calls.push(opts?.auto ? 'install auto' : 'install'); ocr.installing = true; delete ocr.held; return { ...ocr }; },
  ocrCancelInstall: async () => { calls.push('cancel'); ocr.installing = false; ocr.held = true; },
  ocrUninstall: async () => { calls.push('uninstall'); ocr.installed = false; return { ...ocr }; },
  ocrRead: async (path: string) => { calls.push(`read ${path}`); return path.endsWith('.pdf') ? { state: 'text', pages: 1 } : { state: 'text', pages: 1 }; },
  voiceStatus: async () => ({ installed: false, installing: false, progress: 0, running: false, supported: true, engine: 'whisper', apple: { supported: false, installed: false, installing: false }, whisper: { installed: false, installing: false, progress: 0 } }),
  setSessionAttachments: async (_: string, paths: string[]) => { record.attachedPaths = paths; },
  listSessionSummaries: async () => [], listTools: async () => [], listInstalledSkills: async () => [], listExternalSkills: async () => [], listSkills: async () => [], listFiles: async () => [], listChanges: async () => [], listShells: async () => [],
  runningSessions: async () => [], pendingInput: async () => ({}), getMcpStatus: async () => [],
  previewContext: async () => ({ items: [], totalTokens: 0, budget: 128000 }), getGitStatus: async () => ({ repo: false }),
};
(window as any).nekko = new Proxy(bridge, { get(t, k: string) { if (k in t) return t[k]; if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } });
Promise.all([import('react'), import('react-dom/client'), import('../src/renderer/components/ChatPane'), import('../src/renderer/store'), import('../src/renderer/sessionCache')]).then(async ([React, { createRoot }, { ChatPane }, { useStore }, { putCachedSession }]) => {
  await import('@fontsource-variable/geist');
  await import('@fontsource-variable/geist-mono');
  await import('../src/renderer/styles.css');
  putCachedSession(record);
  useStore.setState({ providers, models: catalogs[record.providerId], settings, sessions: [record], activeSessionId: record.id } as any);
  const system = location.hash === '#system' ? (await import('../src/renderer/components/engine/SystemModels')).SystemModels : null;
  createRoot(document.getElementById('root')!).render(React.createElement('div', { style: { height: '100vh', padding: 16 } }, system ? React.createElement(system) : React.createElement(ChatPane, { sessionId: record.id, cleanStart: true })));
  // A drop from the desktop, onto the composer.
  const drop = () => {
    const data = new DataTransfer();
    for (const path of Object.keys(files)) data.items.add(new File(['x'], path.split('/').pop()!));
    const at = document.querySelector('[contenteditable], textarea')!;
    at.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
    at.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  };
  (window as any).chipsFixture = { record, calls, settings, drop };
});
