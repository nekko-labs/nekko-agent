import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { EngineLoadDrawer } from '../src/renderer/components/engine/EngineLoadDrawer';
import '../src/renderer/styles.css';

// Synthetic records only: no host, daemon or engine. One safetensors folder as
// the library lists it on an NVIDIA machine (or a Mac, with `backend: 'metal'`).
// Run: NEKKO_FIXTURE=airllm-engine node apps/desktop/scripts/model-tuning-integration.cjs
const GB = 1024 ** 3;
const MODEL = {
  id: 'safetensors/meta-llama_Llama-3.1-70B-Instruct', name: 'Llama-3.1-70B-Instruct',
  path: '/fixture/models/safetensors/meta-llama_Llama-3.1-70B-Instruct', format: 'safetensors' as const,
  airllmRunnable: true, modality: 'chat' as const, architecture: 'llama', layers: 80, maxContext: 131072,
  parameterSize: '70B', sizeBytes: 141 * GB, addedAt: 0, loaded: false,
};
const saves: Array<{ id: string; preset: unknown }> = [];
const bridge: Record<string, unknown> = {
  engineSaveModelPreset: async (id: string, preset: unknown) => { saves.push({ id, preset }); },
  runtimeLoad: async () => ({ ok: true, message: 'Loaded.' }),
  openPath: async () => undefined,
};
Object.assign(window, { nekko: new Proxy(bridge, { get(target, key: string) { if (key in target) return target[key]; if (key.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });

function Fixture() {
  const [state, setState] = useState({ epoch: 0, backend: 'cuda' as 'cuda' | 'metal', width: 720 });
  Object.assign(window, { integration: {
    reset: (o: { backend?: 'cuda' | 'metal'; width?: number } = {}) => setState((s) => ({ epoch: s.epoch + 1, backend: o.backend ?? 'cuda', width: o.width ?? 720 })),
    saves: () => saves,
  } });
  return (
    <div className="bg-paper text-ink" style={{ minHeight: '100vh', padding: 16, boxSizing: 'border-box' }}>
      <div style={{ maxWidth: state.width, margin: '0 auto' }} key={state.epoch}>
        <EngineLoadDrawer providerId="nekko-engine" model={MODEL} airllmBackend={state.backend} onDone={() => {}} onClose={() => {}} onToggleAutoload={() => {}} />
      </div>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
