import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { UpdateInfo } from '@nekko-agent/shared';
import { useStore } from '../../src/renderer/store';
import { UpdateControl, UpdateProvider } from '../../src/renderer/components/UpdateBanner';
import { UpdateMoments } from '../../src/renderer/components/UpdateMoments';
import { reportAgentWorking } from '../../src/renderer/workingAgents';
import highlights from '../../../../docs/hub/whats-new.json';
import '@fontsource-variable/geist';
import '../../src/renderer/styles.css';

// Synthetic records only: no host, daemon or network. The updater is played by `integration`.
const settings = { providers: [], workspaces: [], experimental: {}, agent: {}, ui: {}, updates: { app: true }, autoUpdate: true } as any;
const calls: string[] = [];
const listeners = new Set<(u: UpdateInfo) => void>();
let version = '0.11.1000';
let built = '2026-12-01';
let offer: Partial<UpdateInfo> = {};
let running: string[] = [];
let info = {} as UpdateInfo;

const base = () => ({ currentVersion: version, notesUrl: '', edition: 'desktop' }) as const;
const set = (next: Partial<UpdateInfo>) => {
  info = { ...info, ...next } as UpdateInfo;
  for (const l of listeners) l(info);
  return info;
};

Object.assign(window, {
  nekko: new Proxy({
    getAppInfo: async () => ({ version, platform: 'win32', edition: 'desktop' }),
    checkForUpdates: async () => { info = { ...base(), state: 'available', releaseDate: '2026-12-23T00:00:00.000Z', highlights, version: '0.12.1010', ...offer }; return info; },
    onUpdateEvent: (cb: (u: UpdateInfo) => void) => { listeners.add(cb); return () => listeners.delete(cb); },
    downloadUpdate: () => { calls.push('download'); set({ state: 'downloading', percent: 0 }); return new Promise<UpdateInfo>((done) => { (window as any).finish = () => done(set({ state: 'downloaded', percent: 100 })); (window as any).fail = () => done(set({ state: 'error', message: 'offline' })); }); },
    quitAndInstall: async () => { calls.push('install'); },
    runningSessions: async () => running,
    pendingInput: async () => ({}),
    openPath: async (url: string) => { calls.push(url); },
  } as any, { get(t, k: string) { if (k in t) return t[k]; if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }),
});

function Fixture() {
  const [run, setRun] = useState(0);
  React.useLayoutEffect(() => { useStore.setState({ sessions: [], providers: [], terminals: [], workspaces: [], settings, settingsLoaded: true } as any); useStore.getState().applyTheme(); }, []);

  Object.assign(window, {
    integration: {
      calls,
      /** Start the app on `v`, built on `on`. The weekly limit is forgotten unless `keep`. */
      launch: (v: string, on: string, opts: { keep?: boolean; offer?: Partial<UpdateInfo>; busy?: string[]; checks?: boolean } = {}) => {
        if (!opts.keep) localStorage.removeItem('nekko_update_prompt_at');
        localStorage.setItem('op_last_version', v);
        version = v; built = on; offer = opts.offer ?? {}; running = opts.busy ?? []; calls.length = 0;
        useStore.setState({ settings: { ...useStore.getState().settings, updates: { app: opts.checks ?? true }, autoUpdate: opts.checks ?? true } } as any);
        setRun((n) => n + 1);
      },
      percent: (percent: number) => { set({ percent }); },
      running: (ids: string[]) => { const stopped = running.filter((id) => !ids.includes(id)); running = ids; for (const id of stopped) reportAgentWorking(id, false); },
      theme: (themePreset: string, theme: string) => { useStore.setState({ settings: { ...useStore.getState().settings, themePreset, theme } } as any); useStore.getState().applyTheme(); },
    },
  });

  return (
    <UpdateProvider key={run}>
      <header className="flex h-10 items-center px-4 text-xs" data-fixture-titlebar><b>Nekko Agent</b><UpdateControl /></header>
      <main className="mx-auto grid max-w-[720px] gap-5 p-5 text-sm">
        <p className="msg-user ml-auto rounded-2xl bg-surface-2 px-4 py-2">Why are the totals off by a cent?</p>
        <p>The tax is rounded twice. I'll round once, at the end.</p>
        <textarea aria-label="Message" className="quiet-field" />
      </main>
      <UpdateMoments built={built} started={Date.now()} />
    </UpdateProvider>
  );
}

createRoot(document.getElementById('root')!).render(<Fixture />);
