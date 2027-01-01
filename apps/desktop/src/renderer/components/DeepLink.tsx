import React, { useEffect, useState } from 'react';
import { useStore } from '../store.js';
import { notificationSessionId, openProgramQuestions, parseWorkflowRunLink } from '../notifications.js';
import { hypergateConnectPort } from '../deepLinks.js';
import { parseArtifactLink, parseSharedLink, pathServer } from '../artifactLinks.js';
import { openSharedLink } from './library/SharedFileLoader.js';
import { fileListed, locateFile } from '../locateFile.js';
import { offerLinkCode, saveOffer } from '../offerCode.js';
import { AUTOMATIONS_LINK, FLEET_SETUP_LINK } from '../../notificationPolicy.js';
import { openFleetSetup } from './fleet/openFleetSetup.js';
import { openSettingsPage } from '../settingsPage.js';
import { Modal } from './primitives/index.js';
import { feedbackLinkSource, openFeedback } from './FeedbackSheet.js';

/**
 * `nekko-agent://` links from other apps.
 *
 * One route today: `nekko-agent://hypergate/connect?port=7777`, which is what
 * Hypergate's "Connect Nekko Agent" button fires. The link is a *request*, never
 * the action: any program on the machine can open a URL, and connecting a
 * gateway means trusting whatever tools it offers in every chat from then on.
 * So the link brings the window forward, names what is asking, and waits for a
 * click. Everything it shows is read back from the daemon itself rather than
 * taken from the URL, which carries nothing but a port.
 */

/** What a link asked for, once we've checked there's really a daemon there. */
interface Ask {
  port: number;
  version: string;
  servers: number;
  /** Already in this install's MCP list, so this is a re-connect. */
  known: boolean;
}

/** Opens a link's file in Library, or says it is not on this computer. */
async function openLinkedFile(path: string): Promise<void> {
  const listDir = (dir: string) => window.nekko.listDir(dir);
  const listed = await fileListed(path, listDir);
  if (listed === false) {
    // The same chain as a link in a chat (#4465): other folders, the repo's worktrees, then git. The pane
    // asks again for the same file and gets the remembered answer, with its "from" line.
    const out = await locateFile(path, listDir, window.nekko.locateInRepo);
    if (!out.found) {
      useStore.getState().pushToast('error', `That file is not on this computer. The link may come from another computer, or the file was moved or deleted. ${out.notFound.checked}`);
      return;
    }
  }
  useStore.getState().openInLibrary(path);
}

export function DeepLinkListener() {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  /** A linked file on another computer: nothing touches its path until the person says so. */
  const [remote, setRemote] = useState<{ path: string; server: string } | null>(null);

  useEffect(() => {
    const off = window.nekko.onDeepLink((url) => {
      if (url === 'nekko-agent://about') {
        window.dispatchEvent(new Event('nekko:about'));
        return;
      }
      const feedbackFrom = feedbackLinkSource(url);
      if (feedbackFrom) {
        openFeedback(feedbackFrom);
        return;
      }
      if (url === FLEET_SETUP_LINK) {
        openFleetSetup();
        return;
      }
      if (url === AUTOMATIONS_LINK) {
        openProgramQuestions();
        return;
      }
      if (url === 'nekko-agent://settings/account') {
        openSettingsPage('account');
        return;
      }
      // A to-do's reminder notification (todos.rs): Next up on its To-dos tab.
      if (url === 'nekko-agent://next-up/todos') {
        useStore.getState().openNextUp('todos');
        return;
      }
      if (url === 'nekko-agent://settings') {
        useStore.getState().setView('settings');
        return;
      }
      // A discount link from nekkoagent.com/go/<code>: remember the code for Upgrade. It is a hint, never an action.
      const offer = offerLinkCode(url);
      if (offer) {
        const saved = saveOffer(offer);
        useStore.getState().pushToast(saved ? 'success' : 'error', saved ? `Offer ${saved} saved. It applies when you upgrade to Nekko Cloud Pro.` : 'Could not save that offer code.');
        return;
      }
      if (url === 'nekko-agent://chat/new') {
        void useStore.getState().newChat().catch(e => useStore.getState().pushToast('error', e.message));
        return;
      }
      // Open in Nekko Agent on a share link's page (#4720): Library, with a loader until the file is open.
      const shared = parseSharedLink(url);
      if (shared) {
        void openSharedLink(shared);
        return;
      }
      // A copied artifact link: open that file in Library, or say it is not on this computer.
      const artifactPath = parseArtifactLink(url);
      if (artifactPath) {
        const server = pathServer(artifactPath);
        if (server) setRemote({ path: artifactPath, server });
        else void openLinkedFile(artifactPath);
        return;
      }
      // Notification links are handled by the notification listener.
      if (notificationSessionId(url) || parseWorkflowRunLink(url)) return;
      const port = hypergateConnectPort(url);
      const { pushToast, refreshHypergate, settings } = useStore.getState();
      if (port === null) {
        pushToast('error', `Nekko Agent did not understand that link: ${url}`);
        return;
      }
      void (async () => {
        // Probe before asking: a link pointing at a port with nothing on it
        // should say so, not open a dialog about a daemon that isn't there.
        await refreshHypergate(port);
        const found = useStore.getState().hypergate;
        if (!found) {
          pushToast('error', `Nothing is serving Hypergate on port ${port}.`);
          return;
        }
        setAsk({
          port,
          version: found.version,
          servers: found.servers,
          known: (settings?.mcpServers ?? []).some((s) => s.id === 'hypergate'),
        });
      })();
    });
    return off;
  }, []);

  if (remote) return <RemoteFileAsk {...remote} onClose={() => setRemote(null)} onOpen={() => { setRemote(null); void openLinkedFile(remote.path); }} />;
  if (!ask) return null;

  const accept = async () => {
    setBusy(true);
    await useStore.getState().connectHypergate(ask.port);
    setBusy(false);
    setAsk(null);
  };

  const heading = ask.known ? 'Reconnect Hypergate?' : 'Connect Hypergate?';
  return (
    <Modal
      title={heading}
      labelledBy="hypergate-link-title"
      onClose={() => setAsk(null)}
      overlayClassName="p-4"
      className="card w-full max-w-md p-4"
    >
      <div>
        <h2 id="hypergate-link-title" className="text-base font-semibold">{heading}</h2>
        <p className="mt-2 text-xs text-ink-soft">
          Hypergate v{ask.version} on port {ask.port} is asking to connect to Nekko Agent.{' '}
          {ask.servers === 1
            ? 'The one server it manages becomes a single entry in your MCP list, and its tools are offered in every chat.'
            : `The ${ask.servers} servers it manages become a single entry in your MCP list, and their tools are offered in every chat.`}
        </p>
        <p className="mt-2 text-xs text-ink-faint">
          Nekko Agent gets its own scoped token, so you can narrow or revoke it from Hypergate at any time.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn btn-outline py-1 text-xs" onClick={() => setAsk(null)} disabled={busy}>Not now</button>
          <button className="btn btn-primary py-1 text-xs" onClick={() => void accept()} disabled={busy}>
            {busy ? 'Connecting…' : ask.known ? 'Reconnect' : 'Connect'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function RemoteFileAsk({ path, server, onClose, onOpen }: { path: string; server: string; onClose: () => void; onOpen: () => void }) {
  const heading = `Open a file from ${server}?`;
  return (
    <Modal title={heading} labelledBy="remote-file-title" onClose={onClose} overlayClassName="p-4" className="card w-full max-w-md p-4">
      <div>
        <h2 id="remote-file-title" className="text-base font-semibold" style={{ overflowWrap: 'anywhere' }}>{heading}</h2>
        <p className="mt-2 text-xs text-ink-soft">
          A link points to a file on another computer. Opening it connects to that computer and may sign in with your account. Open it only if you know {server}.
        </p>
        <p className="mt-2 text-xs text-ink-faint" style={{ overflowWrap: 'anywhere' }}>{path}</p>
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn btn-outline py-1 text-xs" onClick={onClose}>Not now</button>
          <button className="btn btn-primary py-1 text-xs" onClick={onOpen}>Open</button>
        </div>
      </div>
    </Modal>
  );
}
