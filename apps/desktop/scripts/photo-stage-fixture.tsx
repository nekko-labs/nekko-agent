// The Photo and Video stage (spec/chat/chat-modes-and-configurations.md, The stage): the real ChatPane
// against a stub bridge that makes a drawn picture in steps. `localStorage['fixture.scene']` is JSON:
// { type: 'image' | 'video', pictures: 0..3, edit: boolean (a model here can edit), clean, open }. Never contacts a host.
const now = Date.now();
const GB = 1e9;
const scene = { type: 'image', pictures: 0, edit: true, clean: true, open: true, ...JSON.parse(localStorage.getItem('fixture.scene') ?? '{}') };
const LOOKS = { day: ['#7fb2d9', '#f2dcc0', '#5d7f5a', '#33503f'], dusk: ['#30365f', '#e58e6b', '#46405f', '#231f3a'], snow: ['#a8bccb', '#eef1f4', '#dbe4ea', '#8fa5b3'] };
/** A small landscape, so nothing here is a real photo. */
const draw = (look: keyof typeof LOOKS, width = 1024, height = 576) => {
  const c = document.createElement('canvas'); c.width = width; c.height = height;
  const g = c.getContext('2d')!; const [top, low, hill, near] = LOOKS[look];
  const sky = g.createLinearGradient(0, 0, 0, height); sky.addColorStop(0, top); sky.addColorStop(1, low);
  g.fillStyle = sky; g.fillRect(0, 0, width, height);
  g.fillStyle = low; g.beginPath(); g.arc(width * 0.7, height * 0.42, height * 0.11, 0, 7); g.fill();
  const ridge = (y: number, a: number, f: number, color: string) => { g.fillStyle = color; g.beginPath(); g.moveTo(0, height); for (let x = 0; x <= width; x += 8) g.lineTo(x, height * y + Math.sin(x / width * f) * height * a + Math.sin(x / width * f * 2.7) * height * a * 0.4); g.lineTo(width, height); g.fill(); };
  ridge(0.62, 0.08, 7, hill); ridge(0.8, 0.05, 11, near);
  return c.toDataURL('image/jpeg', 0.9);
};
const pictures = [draw('day'), draw('dusk'), draw('snow')];
const generated = (n: number) => scene.oldClip ? { modelId: 'wan', width: 480, height: 832, video: { frames: 33, fps: 16 }, steps: 20, cfgScale: 5, seed: 41, ms: 18000 } : ({ modelId: scene.removed ? 'removed' : n ? 'klein' : 'qwen', width: 1024, height: 576, steps: 20, cfgScale: 4, seed: 41 + n, ms: 18000 });
const asks = ['A quiet valley at midday, soft light', 'Make it dusk, with a low orange sun', 'Now cover it in snow'];
const messages = pictures.slice(0, scene.pictures).flatMap((src, i) => [
  { id: `u${i}`, role: 'user', content: asks[i], createdAt: now - 9e5 + i * 6e4, ...(i ? { images: scene.missing ? ['nekko-blob:pending', pictures[i - 1]] : [pictures[i - 1]] } : {}) },
  { id: `a${i}`, role: 'assistant', content: '', createdAt: now - 9e5 + i * 6e4 + 2e4, images: [src], generated: generated(i) },
]);
const provider = { id: 'fixture', kind: 'openai', enabled: true, label: 'ChatGPT (subscription)', auth: 'subscription', tokenKey: 'fixture' };
const chatModel = { id: 'gpt-fixture', providerId: 'fixture', name: 'GPT fixture', contextWindow: 500000 };
// A new chat each load, so no draft carries over.
const chatId = scene.reopen ?? `photo-${now}`;
const record: any = { id: chatId, title: 'Valley', createdAt: now, updatedAt: now, providerId: 'fixture', modelId: 'gpt-fixture', mode: 'agent', chatType: scene.type, messages, attachments: [], queuedPrompts: [], configurationsOpen: scene.open,
  imageParams: { modelId: scene.type === 'video' ? 'wan' : 'qwen', width: 1024, height: 576, steps: 20, cfgScale: 4, seed: -1 } };
if (scene.receipt) record.clientMessageIds = [scene.receipt];
const settings: any = { providers: [provider], workspaceFolders: [], workspaces: [], theme: 'dark', themePreset: 'x-plum-dark', experimental: {}, agent: {}, ui: { onboarded: true }, onboarded: true, firstPromptIntroSeen: true, showTips: false, commandWall: { zonesIntro: true } };
const library = [
  { id: 'qwen', name: 'Qwen Image', path: '/models/qwen.gguf', modality: 'image', sizeBytes: 13.1 * GB, quantization: 'Q4_K_M' },
  ...(scene.edit ? [{ id: 'klein', name: 'FLUX.2 klein 4B', path: '/models/klein.gguf', modality: 'image', sizeBytes: 2.5 * GB, quantization: 'Q4_0' }] : []),
  { id: 'wan', name: 'Wan 2.2 5B', path: '/models/wan.gguf', modality: 'image', sizeBytes: 3.4 * GB, quantization: 'Q4_K_M' },
];
const can: Record<string, any> = { qwen: [['create'], 20, 4], klein: [['create', 'edit'], 4, 1], wan: [['video'], 20, 5] };
const calls: any[] = [];
const hear = new Set<(e: any) => void>();
const say = (e: any) => hear.forEach((f) => f(e));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let stopped = false;
const bridge: any = {
  getAppInfo: async () => ({ version: '0.0.0-fixture', platform: 'win32' }),
  getSettings: async () => settings, updateSettings: async (p: any) => ({ ...Object.assign(settings, p) }), listProviders: async () => [provider],
  listSessionSummaries: async () => [], listRunners: async () => [], getSession: async () => { if (scene.clipOffline && calls.some(c => c.chat)) throw new Error('Offline'); if (scene.trackReads) calls.push({ read: true }); return { ...record, messages: [...record.messages] }; }, listModels: async () => [chatModel],
  listTerminals: async () => [], listSkillSources: async () => [], skillTargets: async () => [], listConnectors: async () => [], getMessagingStatus: async () => ({}),
  pendingInput: async () => ({}), runningSessions: async () => [], listTasks: async () => [],
  listInstalledSkills: async () => [], listExternalSkills: async () => [], listTools: async () => [], getMcpStatus: async () => [], listSkills: async () => [], listShells: async () => [], listChanges: async () => [], listFiles: async () => [], getUsageSummary: async () => null,
  previewContext: async () => ({ items: [], totalTokens: 0, budget: 128000 }), getGitStatus: async () => ({ repo: false }),
  setSessionOptions: async (_id: string, patch: any) => { calls.push(patch); if (patch.chatType === 'video' && scene.animateDelay) {
      await wait(1300);
      if (scene.animateFail) throw new Error('Video refused');
    }
    if (patch.imageShape && scene.failShape) throw new Error("Shape refused"); await wait((window as any).photoStage.slow ?? 0); if (scene.legacy && (patch.imageShape || patch.imageFields)) return { ...record }; if (patch.imageShape || patch.imageFields) record.imageParams = { ...record.imageParams, ...(patch.imageShape ?? patch.imageFields) }; else Object.assign(record, patch); return { ...record, messages: [...record.messages] }; },
  engineStatus: async () => (await wait((window as any).photoStage?.slowCheck ?? 0), { install: { available: [] }, diffusionInstall: { available: [], binPath: '/engine/sd-server' }, running: false, resident: [], log: [], port: 11500, settings: {} }),
  engineModels: async () => library, engineDownloads: async () => [], machineRecommendations: async () => null,
  engineImageCompanions: async (id: string) => (can[id] ? { label: id, ready: true, files: [], missingBytes: 0, capabilities: can[id][0], defaults: { steps: can[id][1], cfgScale: can[id][2] } } : null),
  onAgentEvent: (f: any) => { hear.add(f); return () => hear.delete(f); },
  stopChat: async () => { stopped = true; },
  getSessionPage: async () => ({ ...record, photoFieldsSupported: !scene.legacy, messages: [...record.messages] }),
  getComposerDraft: async () => scene.animateDelay || scene.reopen?.startsWith('@paired:') ? { revision: '', draft: null } : null,
  setComposerDraft: async (_id: string, _revision: string, draft: any) => {
    calls.push({ autosave: draft?.text, imageCount: draft?.images?.length ?? 0 });
    return { revision: 'saved' };
  },
  localClipFrame: async () => true,
  sendChat: async (opts: any) => {
    calls.push({ chat: opts });
    if (scene.clipOffline) throw new Error('Offline');
  },
  uploadAttachment: async () => { calls.push({ upload: true }); throw new Error('Unexpected upload'); },
  photoReceiptIds: async () => record.clientMessageIds,
  photoSettings: async () => ({ chatType: record.chatType, imageParams: { ...record.imageParams } }),
  photoFields: async () => !scene.legacy,
  photoReceipts: async () => !scene.legacy,
  generateImageTurn: async (o: any) => {
    if (scene.legacy && o.clientMessageId) throw new Error('Invalid image request: clientMessageId');
    if (scene.disconnect) {
      const read = bridge.getSession;
      bridge.getSession = async () => { throw new Error('offline'); };
      setTimeout(() => { bridge.getSession = read; }, 900);
      throw new Error('offline');
    }
    if (record.chatType !== 'image') { calls.push({ refused: true }); throw new Error('Choose an image chat before generating an image.'); }
    // Before 8b69cb5e0a the host request allowlist rejected once before starting a turn.
    if (o.once && (window as any).photoStage.old) {
      calls.push({ rejectedOnce: true });
      throw new Error('Invalid image request: once');
    }
    if (o.clientMessageId) record.clientMessageIds = [o.clientMessageId];
    calls.push({ turn: { ...o, images: o.images?.length ?? 0 } }); stopped = false;
    if (!o.once) Object.assign(record, { imageParams: o.params, modelId: o.params.modelId });
    record.messages.push({ id: `u${now + record.messages.length}`, role: 'user', content: o.prompt, createdAt: Date.now(), ...(o.images ? { images: o.images } : {}) });
    if (scene.duplicate) {
      record.messages.push({ id: 'saved', role: 'assistant', content: 'Previously saved result', createdAt: Date.now() });
      return { duplicate: true };
    }
    const pace = (window as any).photoStage.pace ?? 60;
    say({ type: 'image_status', sessionId: chatId, stage: 'loading', label: 'Loading the image model' });
    await wait(pace * 4);
    // No steps: the still-picture engine reports none.
    say({ type: 'image_status', sessionId: chatId, stage: 'generating', label: 'Generating a 1024×576 image' });
    for (let i = 1; i <= 20 && !stopped; i++) { await wait(pace); while ((window as any).photoStage.hold === i) await wait(50); }
    const id = `a${now + record.messages.length}`;
    record.messages.push({ id, role: 'assistant', content: '', createdAt: Date.now(), images: [o.images ? pictures[1] : pictures[0]], generated: { ...generated(0), modelId: o.params.modelId } });
    say({ type: 'done', sessionId: chatId, messageId: id });
  },
};
Object.assign(window, { nekko: new Proxy(bridge, { get(t, k: string) { if (k in t) return t[k]; if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });
for (const k of ['image', 'video']) localStorage.setItem(`nekko.media-intro.${k}.v1`, 'seen');
import { loadDraft } from '../src/renderer/composerDrafts.js';
import { restoreHostDraft } from '../src/renderer/hostDraft.js';
import { stageWrite } from '../src/renderer/components/agent-console/photoStage.js';
(window as any).photoStage = { record, calls, pictures, parked: () => loadDraft(record.id), pairedFrame: () => restoreHostDraft(record.id, {
  text: 'Keep paired', images: [pictures[0]], paths: [], videos: [],
}), overflow: () => restoreHostDraft(record.id, {
  text: 'Recovered photo edit', images: [...pictures, ...pictures.slice(0, 2)], paths: [], videos: [],
}), delayedPreset: () => stageWrite(record.id, async () => {
  await wait(700);
  record.imageParams = { ...record.imageParams, steps: 27 };
}) };

import('@nekko-agent/shared').then(async ({ summarizeSession }) => {
  const [{ createRoot }, React, { useStore }, { putCachedSession }, { ChatPane }] = await Promise.all([import('react-dom/client'), import('react'), import('../src/renderer/store'), import('../src/renderer/sessionCache'), import('../src/renderer/components/ChatPane')]);
  await import('@fontsource-variable/geist');
  await import('../src/renderer/styles.css');
  document.documentElement.dataset.theme = 'dark';
  document.documentElement.dataset.preset = 'x-plum-dark';
  putCachedSession(record);
  useStore.setState({ pushToast: (_kind: string, toast: string) => calls.push({ toast }), providers: [provider], models: [chatModel], sessions: [summarizeSession(record)], settings, activeSessionId: record.id, running: new Set() } as any);
  const el = React.createElement;
  createRoot(document.getElementById('root')!).render(
    el('div', { className: 'panel', style: { display: 'grid', height: '100vh', background: 'var(--paper)' } },
      el(ChatPane, { sessionId: record.id, cleanStart: scene.clean && !scene.pictures })));
  (window as any).photoStage.ready = true;
});
