import React, { useEffect, useRef } from 'react';
import type { SurfaceEntry } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { layoutFailed, setLayout, useActiveLayout } from '../layouts.js';
import { ModFrame } from '../mods/ModFrame.js';
import { PlugIcon } from '../icons.js';

/*
 * The Agents page with a plugin's layout (#4336): the layout draws the page in
 * its sandboxed frame, set into the page: the strip above it and the edge around
 * it are Nekko's, so nothing the plugin draws can pass for them (#4665). The
 * strip names the plugin and leads back to Nekko's own page. The rail and the
 * title bar stay Nekko's. A layout says it drew with
 * `layout.ready`; one that hasn't within READY_MS, or navigates away, gives
 * the page back to Nekko until the person tries it again.
 */

export const READY_MS = 10_000;

function Layout({ layout }: { layout: SurfaceEntry }) {
  const plugin = layout.from?.name ?? layout.from?.plugin ?? '';
  const ready = useRef(false);

  useEffect(() => {
    ready.current = false;
    const fail = (why: string) => {
      layoutFailed(layout.id);
      useStore.getState().pushToast('info', `${layout.label} ${why}, so the Agents page is Nekko's again. Try it again in Settings › Look and layout.`);
    };
    const timer = setTimeout(() => { if (!ready.current) fail('didn’t draw'); }, READY_MS);
    return () => clearTimeout(timer);
  }, [layout.id, layout.label]);

  return (
    <div className="flex h-full min-h-0 flex-col" data-custom-layout={layout.id}>
      <div className="flex shrink-0 items-center gap-2 px-4 py-1.5 text-xs text-ink-soft">
        <PlugIcon className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate"><span className="font-medium text-ink">{layout.label}</span> · The {plugin} plugin draws everything inside this frame</span>
        <button type="button" className="shrink-0 text-xs text-ink underline decoration-ink-faint underline-offset-2 hover:decoration-ink" onClick={() => void setLayout(null)} data-custom-layout-off>
          Use Nekko’s layout
        </button>
      </div>
      <div className="mx-2 mb-2 min-h-0 flex-1 overflow-hidden rounded-xl ring-1 ring-ink-faint/60" data-plugin-edge>
        <ModFrame
          surface={layout}
          onReady={() => { ready.current = true; }}
          onLeave={(why) => {
            layoutFailed(layout.id);
            useStore.getState().pushToast('info', `${layout.label} ${why === 'focus' ? 'kept taking the keyboard' : 'left its page'}, so the Agents page is Nekko's again. Try it again in Settings › Look and layout.`);
          }}
        />
      </div>
    </div>
  );
}

/** The Agents page: the chosen plugin layout when it can draw, else Nekko's own (`nekko`). */
export function AgentsPage({ nekko }: { nekko: React.ReactNode }) {
  const layout = useActiveLayout();
  return layout ? <Layout key={layout.id} layout={layout} /> : <>{nekko}</>;
}
