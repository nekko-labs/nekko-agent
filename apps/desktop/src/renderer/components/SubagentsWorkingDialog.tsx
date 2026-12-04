import React from 'react';
import { createRoot } from 'react-dom/client';
import { Modal } from './primitives/Modal.js';

let open = false;

/** What the archive refusal says, for the popup and its tests. */
export function subagentsWorkingMessage(titles: string[]): string {
  const named = titles.map((t) => `"${t || 'Sub-agent'}"`);
  return titles.length === 1
    ? `The sub-agent ${named[0]} is still working. It must complete its work before you can archive this chat.`
    : `${titles.length} sub-agents are still working: ${named.join(', ')}. They must complete their work before you can archive this chat.`;
}

/**
 * Tell the user a chat cannot be archived yet because sub-agents below it are
 * still working. Resolves with the sub-agent to open, or null for OK.
 */
export function showSubagentsWorking(kids: Array<{ id: string; title?: string }>): Promise<string | null> {
  if (open || !kids.length) return Promise.resolve(null);
  open = true;
  return new Promise((resolve) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const previous = document.activeElement;
    const finish = (openId: string | null) => {
      root.unmount();
      host.remove();
      open = false;
      if (!openId && previous instanceof HTMLElement && previous.isConnected) previous.focus();
      resolve(openId);
    };
    root.render(<SubagentsWorkingDialog kids={kids} finish={finish} />);
  });
}

function SubagentsWorkingDialog({ kids, finish }: { kids: Array<{ id: string; title?: string }>; finish: (openId: string | null) => void }) {
  const message = subagentsWorkingMessage(kids.map((k) => k.title ?? ''));
  const title = kids.length === 1 ? 'Sub-agent still working' : 'Sub-agents still working';
  return <Modal title={title} labelledBy="subagents-working-title" description={message} onClose={() => finish(null)} zIndex={100} className="card mx-4 w-full max-w-sm p-5">
    <h2 id="subagents-working-title" className="font-semibold">{title}</h2>
    <p className="mt-3 whitespace-pre-line wrap-anywhere text-sm text-ink-soft">{message}</p>
    <div className="mt-5 flex justify-end gap-2">
      <button className="btn btn-outline" onClick={() => finish(kids[0].id)}>{kids.length === 1 ? 'Open sub-agent' : 'Open the first'}</button>
      <button autoFocus className="btn btn-primary" onClick={() => finish(null)}>OK</button>
    </div>
  </Modal>;
}
