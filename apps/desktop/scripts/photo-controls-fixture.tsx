// Real Photo controls/model details against a synthetic bridge. No downloads or inference.
import React from 'react';
import { createRoot } from 'react-dom/client';
import type { DownloadJob } from '@nekko-agent/shared';
import '@fontsource-variable/geist';
import '../src/renderer/styles.css';
const variant = new URLSearchParams(location.search).get('variant');
const qwen = variant === 'qwen-base' || variant === 'qwen-official';
const model: any = qwen ? { id: 'image/leejet_Qwen-Image-2.1-GGUF/qwen_image_2.1-Q4_K', name: 'Qwen Image 2.1', path: '/fixtures/qwen_image_2.1-Q4_K.gguf', modality: 'image', sizeBytes: 12000000000 } : { id: 'klein', name: 'FLUX.2 klein 4B', path: '/fixtures/klein.gguf', modality: 'image', sizeBytes: 2400000000 };
let runtime = false, support = true;
const calls: string[] = [];
const listeners = new Set<(jobs: DownloadJob[]) => void>();
const companionCalls: unknown[][] = [];
const offer = { licenseUrl: 'https://huggingface.co/Qwen/Qwen-Image-2.1/blob/main/LICENSE', bytes: 675_509_688 };
let compact = false, official = false;
let pending: ((ok: boolean) => void) | undefined;
let state: 'downloading' | 'cancelled' | undefined;
const jobs = (): DownloadJob[] => state ? [{ target: model.id, id: `image-companions:${model.id}:vae`, kind: 'model', label: 'Official VAE', state, receivedBytes: 0, startedAt: 1 }] : [];
const notify = () => listeners.forEach(cb => cb(jobs()));
const qwenDefaults = { steps: 20, cfgScale: 6 };
const known: any = {
 engineModels: async () => [model],
 engineStatus: async () => ({ diffusionInstall: { binPath: runtime ? '/fixture/sd-server' : undefined, recommended: { id: 'fixture-vulkan' }, available: [] } }),
 engineImageCompanions: async () => variant === 'qwen-base' ? null : qwen ? {
  setId: 'qwen-image-2.1', label: model.name, ready: compact || official, capabilities: ['create'],
  missingBytes: compact || official ? 0 : 5_058_376_064, defaults: qwenDefaults,
  files: [
   { role: 'llm', source: 'fixture/encoder', bytes: 5_027_784_800, gated: false, usingFallback: false, path: compact || official ? '/fixture/encoder' : undefined },
   { role: 'vae', source: official ? 'fixture/official' : 'fixture/compact', bytes: official ? offer.bytes : 30_591_264, gated: false, usingFallback: !official, path: official ? '/fixture/official' : compact ? '/fixture/compact' : undefined },
  ],
  ...(official ? {} : { officialDecoder: offer }),
 } : ({ setId: 'flux2-klein-4b', label: model.name, ready: support, capabilities: ['create', 'edit'], missingBytes: support ? 0 : 2833494868, defaults: { steps: 4, cfgScale: 1 }, files: [{ role: 'vae', source: 'fixture', bytes: 336213556, path: support ? '/fixture/vae' : undefined }] }),
 engineInstall: async () => { calls.push('install'); if ((window as any).photoFixture.fail) throw Error('Fixture engine unavailable'); runtime = true; return { ok: true, message: 'Ready' }; },
 engineDownloadImageCompanions: async (...args: [string, { acceptOfficialDecoderLicense: boolean }?]) => {
  companionCalls.push(args);
  calls.push('support');
  if (qwen && args[1]?.acceptOfficialDecoderLicense) {
   if (!await new Promise<boolean>(resolve => { pending = resolve; })) return { ok: false, message: 'Fixture official VAE unavailable' };
   official = true;
  } else {
   support = true;
   compact = true;
  }
  return { ok: true, message: 'Ready' };
 },
 engineDownloads: async () => jobs(), onDownloadsUpdated: (cb: (jobs: DownloadJob[]) => void) => { listeners.add(cb); return () => listeners.delete(cb); }, machineRecommendations: async () => ({ imageTasks: [] }),
 setSessionOptions: async (_id: string, patch: any) => { calls.push(JSON.stringify(patch)); return Object.assign(session, patch); },
 engineSaveModelPreset: async () => ({}),
};
const session: any = { id: 'fixture', messages: [], imageParams: { modelId: model.id, width: 1024, height: 1024, ...(qwen ? qwenDefaults : { steps: 4, cfgScale: 1 }), seed: -1 } };
(window as any).nekko = new Proxy(known, { get: (t, k: string) => t[k] ?? (k.startsWith('on') ? () => () => {} : async () => null) });
(window as any).photoFixture = {
 modelId: model.id, calls, companionCalls, fail: false, missingFiles: () => { support = false; notify(); },
 setJob: (job: typeof state) => { state = job; notify(); },
 finishOfficial: (ok: boolean) => { pending?.(ok); pending = undefined; },
};
void (async () => {
 const { ImageModeControls } = await import('../src/renderer/components/agent-console/ImageModeControls');
 const { ImageGeneration } = await import('../src/renderer/components/engine/ImageGeneration');
 const { useStore } = await import('../src/renderer/store');
 useStore.setState({ newImageChat: async () => { calls.push('open-chat'); } });
 function Fixture() {
  const [s, setSession] = React.useState({ ...session });
  return <main style={{ minHeight: '100vh', background: 'var(--paper)', color: 'var(--ink)', padding: '32px 20px' }}><div className="mx-auto max-w-3xl">
   <h1 className="text-xl font-semibold">Photo</h1><p className="mt-2 text-sm text-ink-soft">Describe a picture, or attach a photo and say what to change.</p>
   <section className="card mt-5 p-4"><div className="flex flex-wrap items-start gap-2"><ImageModeControls session={s} onChange={setSession} busy={false} /></div><p className="mt-4 border-t border-line pt-4 text-sm text-ink-faint">A quiet harbour at sunset…</p></section>
   <section className="mt-8"><h2 className="text-base font-semibold">Models · photo model setup</h2><ImageGeneration model={model} onChanged={() => {}} /></section>
   <p className="mt-8 text-xs text-ink-faint">Isolated UI fixture · no real download or image generation</p>
  </div></main>;
 }
 createRoot(document.getElementById('root')!).render(<Fixture />);
})();
