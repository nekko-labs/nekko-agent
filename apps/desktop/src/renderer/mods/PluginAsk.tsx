import React from 'react';
import { createRoot } from 'react-dom/client';
import { Modal } from '../components/primitives/Modal.js';

/*
 * Nekko's own sheet before a plugin opens a system dialog (#4337): the person
 * sees which plugin asks and starts the dialog with their own click, so a
 * frame can't open dialogs by itself or pass one off as Nekko's. One at a
 * time: a plugin asking again while a sheet is open is refused.
 */

let open = false;

export function pluginAskOpen(): boolean {
  return open;
}

/** Shows the sheet; true when the person chose `action`. */
export function askForPlugin(opts: { plugin: string; title: string; message: string; action: string }): Promise<boolean> {
  if (open) return Promise.resolve(false);
  open = true;
  return new Promise((resolve) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const previous = document.activeElement;
    const finish = (ok: boolean) => {
      root.unmount();
      host.remove();
      open = false;
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
      resolve(ok);
    };
    root.render(<PluginAskSheet {...opts} finish={finish} />);
  });
}

export function PluginAskSheet({ plugin, title, message, action, finish }: { plugin: string; title: string; message: string; action: string; finish: (ok: boolean) => void }) {
  return (
    <Modal title={title} labelledBy="plugin-ask-title" description={message} onClose={() => finish(false)} closeOnScrimClick={false} zIndex={100} className="card mx-4 w-full max-w-sm p-5">
      <p className="text-2xs font-medium uppercase tracking-wide text-ink-faint" data-plugin-ask={plugin}>From the plugin {plugin}</p>
      <h2 id="plugin-ask-title" className="mt-1 font-semibold">{title}</h2>
      <p className="mt-3 wrap-anywhere text-sm text-ink-soft">{message}</p>
      <div className="mt-5 flex justify-end gap-2">
        <button autoFocus className="btn btn-outline" onClick={() => finish(false)}>Cancel</button>
        <button className="btn btn-primary" onClick={() => finish(true)} data-plugin-ask-ok>{action}</button>
      </div>
    </Modal>
  );
}
