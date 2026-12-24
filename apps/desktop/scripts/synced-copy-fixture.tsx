import './wall-polish-chrome';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../src/renderer/store';
import { FilePane } from '../src/renderer/components/FilePane';
import { ChatArtifacts } from '../src/renderer/components/ChatArtifacts';
import '../src/renderer/styles.css';

// Synthetic records only: a chat on a laptop that is offline, whose design Nekko Cloud synced here.
const deviceId = '8ac1b572a17-fixture';
const chat = '@f8ac1b572a17:s_fixture';
const dir = '/Users/sam/code/shop/nekko-designs';
const page = '<!doctype html><body style="margin:0;font:16px system-ui;background:#f4efe6;color:#2b2620"><div style="padding:48px"><h1 style="font-size:40px;margin:0 0 8px">Checkout</h1><p>Three frames: cart, address, paid.</p><div style="display:flex;gap:24px;margin-top:32px"><div style="flex:1;height:260px;background:#fff;border-radius:16px;padding:24px">Cart</div><div style="flex:1;height:260px;background:#fff;border-radius:16px;padding:24px">Address</div><div style="flex:1;height:260px;background:#dfe9d8;border-radius:16px;padding:24px">Paid</div></div></div></body>';
const offline = async () => { throw new Error('Laptop is offline'); };
const copy = { id: 'o1', deviceId, device: 'Laptop', path: 'C:/data/cloud/library/k/checkout-design.html', originalPath: `${dir}/checkout-design.html`, title: 'Checkout design', kind: 'design', chat: 'Shop', modifiedAt: Date.UTC(2026, 11, 24, 9), size: page.length };
const bridge: Record<string, unknown> = {
  cloudStatus: async () => ({ library: { on: true, files: {}, remote: [copy] } }),
  onCloudStatus: () => () => {},
  readFile: async (path: string) => { if (path !== copy.path) throw new Error('not found'); return { content: page, truncated: false, binary: false }; },
  readScopedFile: offline, readLinkedFile: offline, searchScopedFiles: offline, listScopedFiles: offline,
};
(window as any).nekko = new Proxy(bridge, { get: (t, k: string) => t[k] ?? (k.startsWith('on') ? () => () => {} : async () => null) });
useStore.setState({ computers: [{ id: 'f8ac1b572a17', name: 'Laptop', state: 'offline', color: 0 }] as any });

const ref = (name: string) => `session-file:${encodeURIComponent(chat)}/${dir}/${name}`;
function Frame({ id, children }: { id: string; children: React.ReactNode }) {
  return <section data-frame={id} className="overflow-hidden rounded-xl bg-surface" style={{ width: 620, height: 420 }}>{children}</section>;
}
createRoot(document.getElementById('root')!).render(<div className="grid gap-4 p-4" style={{ gridTemplateColumns: '620px 620px' }}>
  <Frame id="pane"><FilePane path={ref('checkout-design.html')} /></Frame>
  <Frame id="missing"><FilePane path={ref('not-synced.html')} /></Frame>
  <Frame id="card"><div className="p-4"><ChatArtifacts sessionId={chat} artifacts={[{ path: `${dir}/checkout-design.html`, title: 'Checkout design', filename: 'checkout-design.html' }]} /></div></Frame>
</div>);
