// A photo in the composer of a local model that lacks its projector; no host or provider calls.
// #ask is asked, #line said Not now, #downloading is under way.
localStorage.clear(); // the draft an earlier window parked
const now = Date.now();
const state = location.hash.slice(1);
const modelId = 'lmstudio/ggml-org/Qwen3.8-27B-GGUF/Qwen3.8-27B-Q4_K_M';
const providers: any[] = [{ id: 'nekko-engine', kind: 'llamacpp', enabled: true, label: 'Nekko engine', baseUrl: 'http://127.0.0.1:11500/v1' }];
const models: any[] = [{ id: modelId, providerId: 'nekko-engine', name: 'Qwen3.8 27B', contextLength: 32768, details: { inputModalities: 'text', visionFile: 'missing' } }];
const record: any = { id: 'vision', title: 'New chat', createdAt: now, updatedAt: now, providerId: 'nekko-engine', modelId, mode: 'agent', messages: [], attachedPaths: [], queuedPrompts: [] };
const settings: any = { providers, defaultProviderId: 'nekko-engine', defaultModelId: modelId, workspaceFolders: [], workspaces: [], theme: 'dark', experimental: {}, agent: {}, ui: { onboarded: true }, onboarded: true };
const job = { id: `companions:${modelId}:mmproj-Qwen3.8-27B-BF16.gguf`, kind: 'model', label: 'Qwen3.8 27B', target: modelId, state: 'downloading', receivedBytes: 391_000_000, totalBytes: 931_145_888, startedAt: now };
const bridge: any = {
  getSettings: async () => settings, updateSettings: async (patch: any) => Object.assign(settings, patch),
  listProviders: async () => providers, listModels: async () => models,
  getSession: async () => record, setSessionOptions: async (_: string, patch: any) => Object.assign(record, patch),
  pathForFile: (file: File) => `C:/files/${file.name}`,
  engineDownloads: async () => state === 'downloading' ? [job] : [],
  engineVisionFile: async () => ({ bytes: 931_145_888, held: false }),
  engineDownloadCompanions: async () => ({ ok: true, message: '' }),
  importAttachment: async (_: string, name: string) => `C:/files/${name}`,
  inspectAttachment: async () => null, ocrStatus: async () => ({ installed: false, installing: false, progress: 0, bytes: 1_016_830_848 }),
  setSessionAttachments: async (_: string, paths: string[]) => { record.attachedPaths = paths; },
  voiceStatus: async () => ({ installed: false, installing: false, progress: 0, running: false, supported: true, engine: 'whisper', apple: { supported: false, installed: false, installing: false }, whisper: { installed: false, installing: false, progress: 0 } }),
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
  useStore.setState({ providers, models, settings, sessions: [record], activeSessionId: record.id } as any);
  createRoot(document.getElementById('root')!).render(React.createElement('div', { style: { height: '100vh', padding: 16 } }, React.createElement(ChatPane, { sessionId: record.id, cleanStart: true })));
  // A synthetic photo, dropped onto the composer.
  (window as any).dropPhoto = async () => {
    const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 320;
    const c = canvas.getContext('2d')!;
    c.fillStyle = '#d9d4c8'; c.fillRect(0, 0, 320, 320);
    c.fillStyle = '#f7f5ef'; c.fillRect(60, 40, 200, 240);
    c.fillStyle = '#6b8f71'; for (let i = 0; i < 6; i++) c.fillRect(85 + (i % 2) * 80, 70 + Math.floor(i / 2) * 68, 65, 45);
    const blob: Blob = await new Promise((done) => canvas.toBlob((b) => done(b!), 'image/png'));
    const data = new DataTransfer();
    data.items.add(new File([blob], 'panel.png', { type: 'image/png' }));
    const at = document.querySelector('[contenteditable], textarea')!;
    at.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
    at.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  };
});
