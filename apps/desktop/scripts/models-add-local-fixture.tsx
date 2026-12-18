// Synthetic Models page only: no host, provider, settings or network access.
// Every host call resolves empty; looking for a running local server waits
// until the page says so (window.__finishDiscover), then finds none.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../src/renderer/store';
import { ModelsWorkspace } from '../src/renderer/views/ModelsWorkspace';
import '../src/renderer/styles.css';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
const w = window as unknown as Record<string, unknown>;
let finish: (v: unknown[]) => void = () => {};
w.__finishDiscover = () => finish([]);
const empty = async () => null;
w.nekko = new Proxy({
  discoverProviders: () => new Promise((r) => { finish = r; }),
  engineModels: async () => [{ id: 'm' }],
  listProviders: async () => [],
}, { get: (t: Record<string, unknown>, k: string) => (k in t ? t[k] : k.startsWith('on') ? () => () => {} : empty) });
useStore.setState({ providers: [], providersLoaded: true, refreshProviders: async () => {}, view: 'models', pushToast: () => {} } as never);
createRoot(document.getElementById('root')!).render(<ModelsWorkspace />);
