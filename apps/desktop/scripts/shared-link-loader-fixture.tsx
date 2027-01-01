import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { SharedFileCard, SharedFileLoader, openSharedLink } from '../src/renderer/components/library/SharedFileLoader.js';
import { sealFile } from '../src/renderer/shareCrypto.js';
import type { SharedOpening } from '../src/renderer/sharedLinkOpen.js';
import { useStore } from '../src/renderer/store.js';
import '../src/renderer/styles.css';

// The loader over Library while a share link opens (#4720), in each state, and once live
// (?flow): a stand-in Nekko Cloud answers after a pause and the file opens. No bridge, network or real data.
const link = { id: 'AAAAAAAAAAAAAAAAAAAAAA', key: 'B'.repeat(43) };

function Library({ children, opened }: { children?: React.ReactNode; opened?: string | null }) {
  return (
    <div className="flex h-[320px] w-[620px] overflow-hidden rounded-xl bg-paper text-ink" style={{ boxShadow: '0 0 0 1px var(--line)' }}>
      <nav className="flex w-[150px] flex-col gap-1 bg-surface p-3 text-xs text-ink-soft">
        {['Chats', 'Library', 'Agents', 'Models'].map((n) => <span key={n} className={`rounded-md px-2 py-1 ${n === 'Library' ? 'bg-surface-2 text-ink' : ''}`}>{n}</span>)}
      </nav>
      <div className="relative flex min-w-0 flex-1 flex-col">
        {opened ? (
          <div data-flow-opened className="flex flex-1 flex-col gap-3 p-4" style={{ animation: 'shared-loader-fade 260ms var(--ease-out) both' }}>
            <div className="flex items-center gap-2 text-xs"><span className="btn btn-ghost px-2 py-1 text-xs">‹ Library</span><b className="flex-1 text-sm">{opened}</b></div>
            <div className="grid flex-1 place-items-center rounded-lg bg-surface text-xs text-ink-faint">the shared design</div>
          </div>
        ) : (
          <div className="p-4">
            <div className="text-sm font-semibold">Library</div>
            <div className="mt-3 grid grid-cols-3 gap-3">{Array.from({ length: 6 }, (_, i) => <div key={i} className="h-[72px] rounded-lg bg-surface" />)}</div>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

const STATES: Array<[string, Omit<SharedOpening, 'id' | 'key'>]> = [
  ['downloading', { name: null, stage: 'download', problem: null }],
  ['unlocking', { name: 'checkout-design.html', stage: 'unlock', problem: null }],
  ['your-own-file', { name: 'checkout-design.html', stage: 'open', problem: null, own: true }],
  ['sign-in', { name: null, stage: 'download', problem: 'sign-in' }],
  ['no-access', { name: null, stage: 'download', problem: 'denied' }],
  ['no-longer-shared', { name: null, stage: 'download', problem: 'gone' }],
];

function Gallery() {
  return (
    <main className="flex flex-wrap gap-6 bg-surface-2 p-6">
      {STATES.map(([name, o]) => (
        <section key={name} data-state-frame={name} className="flex flex-col gap-2">
          <span className="text-xs text-ink-soft">{name}</span>
          <Library><SharedFileCard opening={{ ...link, ...o }} /></Library>
        </section>
      ))}
    </main>
  );
}

function Flow() {
  const request = useStore((s) => s.libraryRequest);
  useEffect(() => {
    void (async () => {
      const sealed = await sealFile({ name: 'checkout-design.html', type: 'text/html', bytes: new TextEncoder().encode('<h1>Checkout</h1>') });
      Object.assign(window, {
        nekko: {
          cloudApi: () => new Promise((r) => setTimeout(() => r({ blob: sealed.blob }), 700)),
          saveSharedCopy: async (id: string, name: string) => `/data/shared-with-you/${id}/${name}`,
        },
      });
      await new Promise((r) => setTimeout(r, 900));
      (window as unknown as { flowStarted: boolean }).flowStarted = true;
      await openSharedLink({ id: link.id, key: sealed.key }, 450);
      (window as unknown as { flowDone: boolean }).flowDone = true;
    })();
  }, []);
  return (
    <main className="grid h-screen place-items-center bg-surface-2">
      <div>
        <Library opened={request ? request.path.split('/').pop() : null}><SharedFileLoader /></Library>
      </div>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(location.search.includes('flow') ? <Flow /> : <Gallery />);
