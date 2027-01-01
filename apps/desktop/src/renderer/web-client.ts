import { engineCalls } from '../engineCalls.js';
import { monitorReads } from '../monitorReads.js';
import { setChatOptionsAndDefaults, settingsPatchWithModeReset } from '../chatDefaults.js';
import { AGENT_REPLAY, chatCallResult, chatError, isChatStoreCode, contextBundleOf, ENGINE_LAGGED, HTML_PREVIEW_CHANNELS, IpcChannels, IpcEvents, sessionGetArgs, challengeIsGenuine, deriveKey, ephemeralKeys, publicKeyText, relayAuth, RELAY_PAIRING_VERSION, REMOTE_PROTOCOL_VERSION, helloProof, seal, sessionInfo, sessionKey, open, withApiServerDefaults, RELEASE_NOTES_URL, LOCAL_RELAY_PORT } from '@nekko-agent/shared';
import type { AgentReplay, LocalRelayStatus, NetworkVisibilityStatus, AppSettings, AgentEvent, IndexStatus, NekkoApi, AppInfo, ClaudeCapabilityStatus, ClaudeCodeStatus, ClaudePlanUsageStatus, ClaudePolicyStatus, UpdateInfo, TerminalEvent, OAuthStatus, SubscriptionLimits } from '@nekko-agent/shared';
import { readBrandKey } from './brandStorage.js';
import { openTerminalSocket } from './terminal-socket.js';
import { loadHelloKeys } from './helloKeys.js';
import { withStepUpRetry, type StepUpHandler } from '../stepUpRetry.js';
import { runWebAuthnCeremony } from '../webauthnCeremony.js';
import { webAuthnUnavailableReason } from './secureContext.js';

/**
 * Browser transport for the web/Docker editions: implements the same NekkoApi
 * the Electron preload exposes, but over HTTP (`POST /api/:channel`) and a
 * WebSocket (`/api/events`). Installed only when no Electron preload bridge is
 * present, so the React UI is byte-for-byte identical across runtimes.
 */
/**
 * The local API server, as this edition has to answer for it: it already is one,
 * and it is the one serving this page. `available: false` is what stops the
 * Models tab offering a start button with nothing behind it.
 */
/** No "relay on this computer" in a browser tab; the Remote access card hides it on `available === false`. */
const webLocalRelay: LocalRelayStatus = { running: false, enabled: false, port: LOCAL_RELAY_PORT, available: false };
const webVisibility: NetworkVisibilityStatus = { enabled: false, advertising: false, available: false };

function webApiServerStatus() {
  return {
    settings: withApiServerDefaults(undefined),
    running: true,
    available: false,
    url: location.origin,
    clientUrl: location.origin,
    clients: 0,
    requests: 0,
  };
}

/** A server-side folder path typed by the user; null when cancelled or empty. */
function promptFolder(): string | null {
  return window.prompt('Folder path on the server to add as a workspace:')?.trim() || null;
}

function makeWebClient(): NekkoApi {
  // Token (only needed when the server is exposed beyond localhost). Accept it
  // from the URL once, then remember it for the session.
  const urlToken = new URLSearchParams(location.search).get('token');
  if (urlToken) sessionStorage.setItem('nekko_token', urlToken);
  const token = () => readBrandKey(sessionStorage, 'nekko_token') ?? '';

  const agentCbs = new Set<(e: AgentEvent) => void>();
  const indexCbs = new Set<(s: IndexStatus) => void>();
  const terminalCbs = new Set<(e: TerminalEvent) => void>();
  const changesCbs = new Set<(e: { sessionId: string }) => void>();
  const gitChangedCbs = new Set<(e: { path: string }) => void>();
  const pluginAskCbs = new Set<() => void>();
  const pluginsChangedCbs = new Set<(e: { id: string }) => void>();
  const customizationsCbs = new Set<(doc: import('@nekko-agent/shared').Customizations) => void>();
  const notebookCbs = new Set<(book: import('@nekko-agent/shared').Notebook) => void>();
  const tasksCbs = new Set<(t: import('@nekko-agent/shared').AutomationTask[]) => void>();
  const trainingCbs = new Set<(r: import('@nekko-agent/shared').TrainingRun[]) => void>();
  const workflowCbs = new Set<(s: import('@nekko-agent/shared').WorkflowsSnapshot) => void>();
  const automationPhoneCbs = new Set<(c: import('@nekko-agent/shared').RemoteAutomationsChange) => void>();
  const todoCbs = new Set<(b: import('@nekko-agent/shared').TodoBook) => void>();
  const imageCbs = new Set<(view: import('@nekko-agent/shared').ImageView) => void>();
  const linuxImageCbs = new Set<(view: import('@nekko-agent/shared').LinuxImageView) => void>();
  const allocationCbs = new Set<(now: import('@nekko-agent/shared').FleetAllocationEvent) => void>();
  const runnerCbs = new Set<(views: import('@nekko-agent/shared').RunnerView[]) => void>();
  const githubSetupCbs = new Set<(view: import('@nekko-agent/shared').GithubSetupView) => void>();
  const oauthStatusCbs = new Set<(s: OAuthStatus) => void>();
  const connectorAccountStatusCbs = new Set<(s: import('@nekko-agent/shared').AccountSignInStatus) => void>();
  const cloudStatusCbs = new Set<(s: import('@nekko-agent/shared').CloudStatus) => void>();
  const limitsUpdatedCbs = new Set<(e: { tokenKey: string; limits: SubscriptionLimits }) => void>();
  const downloadsUpdatedCbs = new Set<(jobs: import('@nekko-agent/shared').DownloadJob[]) => void>();
  const modelsUpdatedCbs = new Set<(e: { providerId: string }) => void>();
  const backgroundCbs = new Set<(state: import('@nekko-agent/shared').BackgroundState) => void>();
  const simulatorsCbs = new Set<(e: import('@nekko-agent/shared').SimulatorsUpdated) => void>();
  const replayCbs = new Set<(r: AgentReplay) => void>();
  const disconnected = new Set<() => void>();
  const lagCbs = new Set<() => void>();
  // Narrowing the agent event stream: only over the server's own socket to nekkod.
  let subscribe: (ids: string[] | null) => void = () => {};
  // Server build version captured when this tab loaded (for refresh detection).
  let loadVersion: string | null = null;
  const dispatchEvent = (channel: string, payload: any) => {
    if (channel === IpcEvents.agentEvent) agentCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.indexProgress) indexCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.terminalEvent) terminalCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.changesUpdated) changesCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.gitChanged) gitChangedCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.customizationsChanged) customizationsCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.notebookChanged) notebookCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.pluginsChanged) pluginsChangedCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.pluginToolAsk || channel === IpcEvents.pluginToolAskDone) pluginAskCbs.forEach((cb) => cb());
    else if (channel === IpcEvents.tasksUpdated) tasksCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.backgroundUpdated) backgroundCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.simulatorsUpdated) simulatorsCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.trainingUpdated) trainingCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.workflowsUpdated) workflowCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.remoteAutomationsChanged) automationPhoneCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.todosUpdated) todoCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.runnerImageChanged) imageCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.runnerLinuxImageChanged) linuxImageCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.fleetAllocationChanged) allocationCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.runnerChanged) runnerCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.runnerGithubChanged) githubSetupCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.oauthStatus) oauthStatusCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.connectorAccountStatus) connectorAccountStatusCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.cloudStatus) cloudStatusCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.limitsUpdated) limitsUpdatedCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.downloadsUpdated) downloadsUpdatedCbs.forEach((cb) => cb(payload));
    else if (channel === IpcEvents.modelsUpdated) modelsUpdatedCbs.forEach((cb) => cb(payload));
  };

  // Relay transport: when the page is opened with ?relay=&room=&key=[&pair=],
  // talk to a paired local agent through the relay instead of a same-origin
  // server. This is how a phone drives your local model. The native mobile app
  // has no URL query, so we also accept creds saved in localStorage by the
  // pairing screen. Every connection must complete the E2E HELLO handshake
  // (device identity + optional one-time pairing code) before the agent serves
  // it; revoked/unknown devices are denied and sent back to pairing.
  const p = new URLSearchParams(location.search);
  let relayUrl = p.get('relay');
  let room = p.get('room');
  let key = p.get('key');
  let hostKey = p.get('host');
  let pairCode: string | null = p.get('pair');
  const savedPin = (() => {
    try {
      return JSON.parse(localStorage.getItem('nekko_relay') || 'null');
    } catch {
      return null;
    }
  })();
  if (relayUrl && room && key && savedPin?.room === room && savedPin.hostKey && savedPin.hostKey !== hostKey) {
    // A link can't replace the computer this browser pinned (decision 0041). A reset gets a new room.
    alert('This link names a different computer than the one you paired with. Forget that computer first if it was reset.');
    relayUrl = room = key = hostKey = pairCode = null;
    history.replaceState(null, '', location.pathname);
  }
  if (relayUrl && room && key) {
    // Persist creds and scrub them from the address bar/history right away.
    localStorage.setItem('nekko_relay', JSON.stringify({ relay: relayUrl, room, key, hostKey, v: RELAY_PAIRING_VERSION }));
    try {
      history.replaceState(null, '', location.pathname);
    } catch {
      /* ignore */
    }
  } else {
    try {
      const saved = JSON.parse(localStorage.getItem('nekko_relay') || 'null');
      if (saved?.relay && saved?.room && saved?.key && saved.v !== RELAY_PAIRING_VERSION) {
        // Saved before the computer's last change of pairing (decisions 0036, 0041): pair again.
        localStorage.removeItem('nekko_relay');
        sessionStorage.setItem('nekko_relay_denied', 'pair-again');
        alert('Nekko Agent changed how devices connect. Pair this device again from Settings → Remote access on your computer.');
      } else if (saved?.relay && saved?.room && saved?.key) {
        relayUrl = saved.relay;
        room = saved.room;
        key = saved.key;
        hostKey = saved.hostKey ?? null;
        // Native pairing screen stores the one-time code alongside the creds
        // (there's no URL to carry it after the reload).
        if (saved.pair) pairCode = saved.pair;
      }
    } catch {
      /* ignore */
    }
  }
  let call: (channel: string, ...args: unknown[]) => Promise<any>;
  // Send the phone's push token to the relay (relay transport only).
  let registerPush: (token: string, platform: string) => Promise<void> = async () => {};
  // A terminal's own binary socket, when the server runs behind nekkod; null
  // sends the pane down the event-bus path (the relay, the in-process host).
  let openTerminalStream: NonNullable<NekkoApi['openTerminalStream']> = async () => null;

  if (relayUrl && room && key) {
    // Stable device identity for the agent's paired-device registry.
    let deviceId = localStorage.getItem('nekko_device_id');
    if (!deviceId) {
      deviceId = crypto.randomUUID();
      localStorage.setItem('nekko_device_id', deviceId);
    }
    const cap = (window as { Capacitor?: { getPlatform?: () => string } }).Capacitor;
    const platform = cap?.getPlatform?.() ?? 'web';
    const ua = navigator.userAgent;
    const deviceName = /iPhone/.test(ua)
      ? 'iPhone'
      : /iPad/.test(ua)
        ? 'iPad'
        : /Android/.test(ua)
          ? 'Android phone'
          : /Mac/.test(ua)
            ? 'Mac browser'
            : /Windows/.test(ua)
              ? 'Windows browser'
              : 'Browser';

    const pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
    let nextId = 1;
    let relay: WebSocket | null = null;
    let welcomed = false;
    // The room key only carries the computer's challenge. It proves nothing:
    // every device ever paired held it. The pinned host key's signature does.
    const keyP = deriveKey(key, room);
    // This connection's key, from the exchange the challenge starts.
    let session: CryptoKey | null = null;
    // This browser's device key: every HELLO is signed with it (protocol 5, decision 0036).
    const helloKeysP = loadHelloKeys();
    // The connection's challenge and request counter (relay replay protection).
    let challenge: string | null = null;
    let seq = 0;
    let sendQueue: Promise<void> = Promise.resolve();
    const answer = async (c: { challenge: string; eph: string; sig: string }) => {
      if (!hostKey || !(await challengeIsGenuine(hostKey, room!, c))) return;
      const ours = await ephemeralKeys();
      const eph = await publicKeyText(ours.publicKey);
      const sealedTo = await sessionKey(ours.privateKey, c.eph, sessionInfo(room!, c.challenge, c.eph, eph));
      const proof = await helloProof(await helloKeysP, deviceId!, room!, c.challenge, c.eph, eph);
      const hello = {
        type: 'hello', deviceId, name: deviceName, platform, protocol: REMOTE_PROTOCOL_VERSION, challenge: c.challenge, ...proof,
        ...(pairCode ? { pair: pairCode } : {}),
      };
      welcomed = false;
      session = sealedTo;
      challenge = c.challenge;
      seq = 0;
      relay?.send(JSON.stringify({ eph, enc: await seal(sealedTo, hello) }));
      // A replayed challenge gets a HELLO nobody can read: don't wait for ever.
      const sent = relay;
      setTimeout(() => {
        if (!welcomed && relay === sent) sent?.close();
      }, 15_000);
    };
    const onDenied = (reason: string) => {
      // Kicked out of the registry (revoked, or a stale/used pairing link).
      localStorage.removeItem('nekko_relay');
      sessionStorage.setItem('nekko_relay_denied', reason);
      if (cap) location.reload(); // native shell → back to the pairing screen
      else alert(`This device can't reach the paired computer (${reason}). Pair it again from Settings → Remote access.`);
    };
    const handle = async (frame: any) => {
      if (frame.type === 'welcome') {
        welcomed = true;
        pairCode = null; // enrollment done; never resend the code
        sessionStorage.removeItem('nekko_relay_denied');
        // Drop a stored one-time code so it never leaks or gets replayed.
        localStorage.setItem('nekko_relay', JSON.stringify({ relay: relayUrl, room, key, hostKey, v: RELAY_PAIRING_VERSION }));
      } else if (frame.type === 'denied') {
        onDenied(String(frame.reason || 'denied'));
      } else if (frame.type === 'res' && pending.has(frame.id)) {
        const { resolve, reject } = pending.get(frame.id)!;
        pending.delete(frame.id);
        frame.error ? reject(chatError(frame.error, isChatStoreCode(frame.code) ? frame.code : null)) : resolve(frame.result);
      } else if (frame.type === 'event') {
        dispatchEvent(frame.channel, frame.payload);
      }
    };
    // The relay checks a credential derived from the secret, never the secret (decision 0036).
    const authP = relayAuth(key, room);
    const connect = async () => {
      welcomed = false;
      session = null;
      const auth = await authP;
      relay = new WebSocket(`${relayUrl.replace(/\/$/, '')}/relay?role=client&room=${encodeURIComponent(room)}&key=${encodeURIComponent(auth)}`);
      // The computer sends each new connection a signed challenge; the HELLO answers it.
      relay.onmessage = async (ev) => {
        let env: any;
        try {
          env = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (env.enc) {
          try {
            if (session) return handle(await open(session, env.enc));
          } catch {
            /* a new challenge, or tampered: read below */
          }
          try {
            // Under the room key only a challenge counts: anyone ever paired could have sealed this.
            const frame = await open<any>(await keyP, env.enc);
            if (frame.type === 'challenge') await answer(frame);
          } catch {
            /* tampered / wrong key */
          }
        }
        // When the computer (re)connects after us it challenges this connection itself.
      };
      relay.onclose = (ev) => {
        welcomed = false;
        // A close isn't sealed, so it ends nothing: a real removal comes back as a
        // sealed refusal on the next dial. The relay refusing this pairing may mean
        // the computer was reset, so say so, and keep trying at an easier pace.
        const refused = ev.code === 1008 && /bad pairing key/i.test(ev.reason);
        if (refused) sessionStorage.setItem('nekko_relay_denied', 'pair-again');
        setTimeout(() => void connect(), refused ? 15_000 : 1000);
      };
    };
    void connect();
    const ready = () =>
      new Promise<void>((res, rej) => {
        if (welcomed) return res();
        const t = setInterval(() => {
          if (welcomed) {
            clearInterval(t);
            res();
          }
        }, 50);
        setTimeout(() => {
          clearInterval(t);
          rej(new Error('relay not connected'));
        }, 10000);
      });
    call = async (channel, ...args) => {
      await ready();
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        // Sealed and sent one at a time, so requests leave in seq order.
        const sent = sendQueue.then(async () => {
          const enc = await seal(session!, { type: 'req', id, seq: ++seq, challenge, channel, args });
          relay!.send(JSON.stringify({ enc }));
        });
        sendQueue = sent.catch(() => {});
        sent.catch((e) => {
          pending.delete(id);
          reject(e);
        });
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            reject(new Error(`${channel}: timed out`));
          }
        }, 120000);
      });
    };
    registerPush = async (token, platform2) => {
      await ready();
      relay!.send(JSON.stringify({ type: 'register-push', token, platform: platform2, deviceId }));
    };
  } else {
    // HTTP transport (same-origin web server).
    call = async (channel, ...args) => {
      const res = await fetch(`/api/${channel}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token() ? { Authorization: `Bearer ${token()}` } : {}),
        },
        body: JSON.stringify({ args }),
      });
      if (!res.ok) {
        // The server sends the host's own error message; show that, not just the status.
        // A chat store failure also names its stable code (#5109).
        const body = (await res.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
        const detail = typeof body?.error === 'string' ? body.error : '';
        throw chatError(detail || `${channel}: HTTP ${res.status}`, isChatStoreCode(body?.code) ? body.code : null);
      }
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    };
    let ws: WebSocket | null = null;
    // The chats whose agent event stream this page takes (null: every chat's);
    // nekkod narrows the stream to them.
    let narrowTo: string[] | null = null;
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const params = new URLSearchParams();
      if (narrowTo) params.set('sessions', narrowTo.join(','));
      if (token()) params.set('token', token());
      const q = params.toString() ? `?${params}` : '';
      const socket = new WebSocket(`${proto}://${location.host}/api/events${q}`);
      if (ws) socket.onopen = () => lagCbs.forEach((cb) => cb());
      ws = socket;
      socket.onmessage = (ev) => {
        try {
          const { channel, payload } = JSON.parse(ev.data);
          if (channel === AGENT_REPLAY) replayCbs.forEach((cb) => cb(payload));
          else if (channel === ENGINE_LAGGED) lagCbs.forEach((cb) => cb());
          else dispatchEvent(channel, payload);
        } catch {
          /* ignore malformed frames */
        }
      };
      socket.onclose = () => { disconnected.forEach((cb) => cb()); setTimeout(connect, 1000); }; // auto-reconnect
    };
    connect();
    subscribe = (ids) => {
      narrowTo = ids ? [...new Set(ids)] : null;
      if (ws?.readyState !== WebSocket.OPEN) return; // sent with the next connect
      ws.send(JSON.stringify({ channel: 'daemon:subscribe', args: [narrowTo] }));
    };
    openTerminalStream = async (id, handlers) => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const q = token() ? `?token=${encodeURIComponent(token())}` : '';
      return openTerminalSocket(`${proto}://${location.host}/api/term/${encodeURIComponent(id)}${q}`, handlers);
    };
  }

  // A guarded call refused `step-up-required` opens the page's step-up sheet and runs again once confirmed (SK-5).
  let stepUpHandler: StepUpHandler | null = null;
  const servesHtmlPreviews = !(relayUrl && room && key) && location.protocol === 'http:';
  const transport = call;
  call = monitorReads((channel, ...args) => withStepUpRetry(() => transport(channel, ...args), () => stepUpHandler), token);

  return {
    ...engineCalls(call),
    getSettings: () => call(IpcChannels.settingsGet),
    updateSettings: (patch, expectedPrompts) => call(IpcChannels.settingsUpdate, settingsPatchWithModeReset(patch), ...(expectedPrompts ? [expectedPrompts] : [])),

    saveProvider: (p) => call(IpcChannels.providersSave, p),

    runtimeAutoFit: (providerId, modelId, budgetFraction, parallelSlots) =>
      call(IpcChannels.runtimeAutoFit, providerId, modelId, budgetFraction, parallelSlots),
  supportStar: () => call(IpcChannels.supportStar),
  feedbackInfo: () => call(IpcChannels.feedbackInfo),
  voiceInstall: (engine) => call(IpcChannels.voiceInstall, engine),
  voiceCancelInstall: () => call(IpcChannels.voiceCancelInstall),
  voiceUninstall: (engine) => call(IpcChannels.voiceUninstall, engine),
  voiceTranscribe: (wav) => call(IpcChannels.voiceTranscribe, wav),
  voicePermission: async () => ({ status: 'Use browser microphone permissions', platform: 'web' }),
  engineStatus: () => call(IpcChannels.engineStatus),
    engineDownloadImageCompanions: (modelId, options) => options === undefined
      ? call(IpcChannels.engineDownloadImageCompanions, modelId)
      : call(IpcChannels.engineDownloadImageCompanions, modelId, options),
    // This edition already is the server, so there is nothing to switch on: the
    // Models tab reads `running: false` here and says so instead of offering a
    // toggle that could not do anything.
    apiServerStatus: async () => webApiServerStatus(),
    apiServerSave: async () => webApiServerStatus(),
    apiServerNewToken: async () => webApiServerStatus(),
    // No binary ships with this edition to link; the CLI is an npm install here.
    cliInstallStatus: async () => ({ available: false, installed: false, onPath: false, command: 'npx nekko-agent' }),
    cliInstall: async () => ({ available: false, installed: false, onPath: false, command: 'npx nekko-agent' }),
    getGpuStats: () => call(IpcChannels.gpuStats),
  processesList: () => call(IpcChannels.processesList),
  processesStop: (pid) => call(IpcChannels.processesStop, { pid }),

    getSession: (id, opts) => call(IpcChannels.sessionGet, ...sessionGetArgs(id, opts)),
    setSessionSupportingWorkspaces: (sessionId, workspaceIds) =>
      call(IpcChannels.sessionSetSupportingWorkspaces, sessionId, workspaceIds),
    sendChat: (opts) => call(IpcChannels.chatSend, opts),
  interruptQueuedPrompt: (sessionId, index, brain) => call(IpcChannels.chatInterruptQueued, sessionId, index, brain),
  sendQueuedPrompt: (sessionId, index, brain) => call(IpcChannels.chatSendQueued, sessionId, index, brain),
  suggestReplies: (sessionId) => call(IpcChannels.chatSuggest, sessionId),

    listTerminals: () => call(IpcChannels.terminalsList),
    openTerminalStream: (id, handlers) => openTerminalStream(id, handlers),
    terminalSnapshot: (id, opts) => (opts ? call(IpcChannels.terminalSnapshot, id, opts) : call(IpcChannels.terminalSnapshot, id)),

    previewContext: (sessionId, attachedPaths) => call(IpcChannels.contextPreview, sessionId, attachedPaths).then(contextBundleOf),
    toggleContextItem: (sessionId, itemId, included, pinned) =>
      call(IpcChannels.contextToggle, sessionId, itemId, included, pinned),

    configureSandbox: (id, image) => call(IpcChannels.sandboxConfigure, id, image),
  cleanupSandbox: (id, identity) => call(IpcChannels.sandboxCleanup, id, identity),
  sandboxStatus: (id) => call(IpcChannels.sandboxStatus, id),
  sandboxDiff: (id) => call(IpcChannels.sandboxDiff, id),
  applySandboxDiff: (id, identity, diffId, paths) => call(IpcChannels.sandboxApplyDiff, id, identity, diffId, paths) as Promise<never>,
  setSessionOptions: (id, patch, opts) => setChatOptionsAndDefaults({
    setSessionOptions: (id, patch) => call(IpcChannels.sessionSetOptions, id, patch),
    updateSettings: (patch) => call(IpcChannels.settingsUpdate, settingsPatchWithModeReset(patch)),
  }, id, patch, opts),
  getHistoryUsage: () => call(IpcChannels.sessionsHistoryUsage),
  clearHistory: (range) => call(IpcChannels.sessionsClearHistory, range),

    // No native picker in the browser, ask for server-side path(s).
    openFilesDialog: async () => {
      const p = window.prompt('File path(s) on the server to attach (comma-separated):');
      return p ? p.split(',').map((s) => s.trim()).filter(Boolean) : [];
    },
    normalizeHeic: (dataUrl) => call(IpcChannels.attachmentNormalizeHeic, dataUrl),
    // A browser never learns where a pasted file lives; everything is imported.
    pathForFile: () => '',
    openPath: async (target) => {
      window.open(/^https?:\/\//i.test(target) ? target : `file://${target}`, '_blank');
    },

    listMemory: (scope, workspaceId) => call(IpcChannels.memoryList, scope, workspaceId),
    saveMemory: (entry) => call(IpcChannels.memorySave, entry),

    // No native folder picker in the browser, ask for a server-side path.
    pickFolder: async () => promptFolder(),
    addWorkspace: async () => {
      const p = promptFolder();
      return p ? call(IpcChannels.workspaceAddByPath, p) : call(IpcChannels.workspaceList);
    },

    // The Local Web UI server serves pages on a port of its own, over plain
    // http. A relayed browser can't reach it, and a page behind an https proxy
    // can't frame it, so both keep the scriptless preview.
    ...(servesHtmlPreviews ? {
      serveHtmlPreview: (path: string, options: import('@nekko-agent/shared').HtmlPreviewOptions) => call(HTML_PREVIEW_CHANNELS.serve, path, options),
      releaseHtmlPreview: (id: string) => call(HTML_PREVIEW_CHANNELS.release, id),
      htmlPreviewAlive: (id: string) => call(HTML_PREVIEW_CHANNELS.alive, id),
      probePreviewLink: (url: string) => call(HTML_PREVIEW_CHANNELS.probe, url),
    } : {}),






    pluginCatalog: (refresh?: boolean) => call(IpcChannels.pluginsCatalog, refresh ?? false),
    inspectCatalogPlugin: (id: string) => call(IpcChannels.pluginsCatalogInspect, id),
    pluginCatalogImage: (id: string, path: string) => call(IpcChannels.pluginsCatalogImage, id, path),
    installCatalogPlugin: (id: string, approve?: string) => call(IpcChannels.pluginsCatalogInstall, id, approve),
    inspectGitPlugin: (url: string, ref?: string) => call(IpcChannels.pluginsInspectGit, { url, ...(ref ? { ref } : {}) }),
    installGitPlugin: (url: string, ref?: string, approve?: string) =>
      call(IpcChannels.pluginsInstallGit, { url, ...(ref ? { ref } : {}) }, approve),
    pluginRunTool: (id, req) => call(IpcChannels.pluginsRunTool, id, req),
    answerPluginToolAsk: async (id, approved) => { await call(IpcChannels.pluginsAnswerToolAsk, id, approved); },
    pluginChatGet: (id, chat, key) => chatCallResult(() => call(IpcChannels.pluginsChatGet, id, chat, key)),
    pluginChatSet: (id, chat, key, value) => chatCallResult(async () => { await call(IpcChannels.pluginsChatSet, id, chat, key, value); return null; }),
    pluginChatDelete: (id, chat, key) => chatCallResult(async () => { await call(IpcChannels.pluginsChatDelete, id, chat, key); return null; }),
    pluginChatKeys: (id, chat) => chatCallResult(() => call(IpcChannels.pluginsChatKeys, id, chat)),
        listExternalSkills: () => call(IpcChannels.skillsExternal),




    connectConnector: (kind, t, settings) => call(IpcChannels.connectorConnect, kind, t, settings),
    disconnectConnector: (kind) => call(IpcChannels.connectorDisconnect, kind),
    fetchConnector: (kind, query) => call(IpcChannels.connectorFetch, kind, query),
    importConnectorCli: (kind) => call(IpcChannels.connectorImportCli, kind),


    saveGuardrail: async (rule) => {
      const settings: AppSettings = await call(IpcChannels.settingsGet);
      const guardrails = settings.guardrails.filter((g) => g.id !== rule.id);
      guardrails.push(rule);
      const updated: AppSettings = await call(IpcChannels.settingsUpdate, { guardrails });
      return updated.guardrails;
    },

    getLimits: (tokenKey, refresh) => call(IpcChannels.limitsGet, tokenKey, refresh),
    getLimitsProblem: (tokenKey) => call(IpcChannels.limitsProblem, tokenKey),


    startRemotePairing: (route) => (route && route !== 'auto' ? call(IpcChannels.remotePair, null, { route }) : call(IpcChannels.remotePair)),
    // Connected computers are the desktop app's: a server has no window to show them in.
    listComputers: async () => [],
    refreshConnectedActivity: async () => [],
    pairComputer: () => Promise.reject(new Error('Connected computers are in the desktop app.')),
    renameComputer: async () => [],
    setComputerColor: async () => [],
    forgetComputer: async () => [],
    setComputerIcon: async () => [],
    computerStats: async () => ({ system: null, gpu: null }),
    computerEngineStatus: async () => null,
    computerRead: async () => null,
    computerModelServer: async () => null,
    computerModels: async () => null,
    createSessionOn: () => Promise.reject(new Error('Connected computers are in the desktop app.')),
    connectFleetComputer: () => Promise.reject(new Error('Connected computers are in the desktop app.')),
    computerCatalog: async () => null,
    onComputersUpdated: () => () => {},
    nearbyComputers: async () => [],
    openComputerLobby: () => Promise.reject(new Error('Connected computers are in the desktop app.')),
    answerComputerLobby: async () => {},
    closeComputerLobby: async () => {},
    joinComputerLobby: () => Promise.reject(new Error('Connected computers are in the desktop app.')),
    onComputerLobby: () => () => {},
    // The web and self-hosted editions run on a server: the relay that ships beside
    // them is apps/relay-server itself, so there is nothing for this page to start.
    localRelayStatus: async () => webLocalRelay,
    localRelayStart: async () => webLocalRelay,
    localRelayStop: async () => webLocalRelay,
    localRelaySetLan: async () => webLocalRelay,
    networkVisibilityStatus: async () => webVisibility,
    networkVisibilityStart: async () => webVisibility,
    networkVisibilityStop: async () => webVisibility,
    // The question comes up on the computer's own screen, so only its window explains it.
    networkAskStatus: async () => ({ waiting: [], later: [] }),
    networkAskAnswer: async () => ({ waiting: [], later: [] }),
    onNetworkAsk: () => () => {},
    onRemoteAutomations: (cb) => {
      automationPhoneCbs.add(cb);
      return () => automationPhoneCbs.delete(cb);
    },
    // Settings → Security over the Local Web UI's socket (SK-5): the same channels as the desktop.
    // In a browser WebAuthn runs in this page, bound to its own host: it needs a secure context.
    webAuthnCeremony: async (request) => {
      const why = webAuthnUnavailableReason(window);
      if (why) return { ok: false, error: why };
      return runWebAuthnCeremony({ ...request, rpId: location.hostname }, navigator.credentials as never);
    },
    setStepUpHandler: (handler) => { stepUpHandler = handler; },

    // Local Web UI: "update" = the server got a newer build since this tab
    // loaded; we just suggest a refresh (no installer to run in the browser).
    getAppInfo: () => call(IpcChannels.appInfo) as Promise<AppInfo>,
    getClaudePolicy: () => call(IpcChannels.claudePolicy) as Promise<ClaudePolicyStatus>,
    getClaudeCapability: (providerId, capability) => call(IpcChannels.claudeCapability, providerId, capability) as Promise<ClaudeCapabilityStatus>,
    getClaudePlanUsage: (providerId) => call(IpcChannels.claudePlanUsage, providerId) as Promise<ClaudePlanUsageStatus>,
    claudeFolderTrust: (sessionId) => call(IpcChannels.claudeFolderTrust, sessionId) as Promise<import('@nekko-agent/shared').ClaudeFolderTrust>,
    claudeTrustFolder: (sessionId, folder, on) => call(IpcChannels.claudeTrustFolder, sessionId, folder, on) as Promise<import('@nekko-agent/shared').ClaudeFolderTrust>,
    claudeBackgroundTasks: () => call(IpcChannels.claudeBackgroundTasks) as Promise<Record<string, number>>,
    acpApps: () => call(IpcChannels.acpApps) as Promise<import('@nekko-agent/shared').AcpAppStatus[]>,
    acpSignIn: (appId: string) => call(IpcChannels.acpSignIn, appId) as Promise<import('@nekko-agent/shared').AcpSignInStatus>,
    getClaudeCodeStatus: (providerId, account) => call(IpcChannels.claudeCodeStatus, providerId, account) as Promise<ClaudeCodeStatus>,
    detectHypergate: (port) => call(IpcChannels.mcpHypergate, port),
    connectHypergate: (port) => call(IpcChannels.mcpHypergateConnect, port),
    checkHypergate: (port) => call(IpcChannels.mcpHypergateCheck, port),
    startHypergate: (port) => call(IpcChannels.mcpHypergateStart, port),
    requestHypergateLogin: (service, reason) => call(IpcChannels.mcpHypergateLogin, service, reason),
    registerPushToken: (token, platform) => registerPush(token, platform),
    checkForUpdates: async () => {
      const info = (await call(IpcChannels.appInfo)) as AppInfo;
      if (loadVersion === null) loadVersion = info.version;
      const stale = info.version !== loadVersion;
      return {
        state: stale ? 'available' : 'none',
        currentVersion: loadVersion,
        version: stale ? info.version : undefined,
        notesUrl: RELEASE_NOTES_URL,
        edition: 'web',
      } as UpdateInfo;
    },
    downloadUpdate: async () =>
      ({ state: 'available', currentVersion: loadVersion ?? '', notesUrl: RELEASE_NOTES_URL, edition: 'web' } as UpdateInfo),
    quitAndInstall: async () => {
      location.reload();
    },

    onAgentEvent: (cb) => {
      agentCbs.add(cb);
      return () => agentCbs.delete(cb);
    },
    subscribeAgentEvents: (ids) => subscribe(ids),
    onAgentReplay: (cb) => {
      replayCbs.add(cb);
      return () => replayCbs.delete(cb);
    },
    onEngineDisconnected: (cb) => {
      disconnected.add(cb);
      return () => { disconnected.delete(cb); };
    },
    onEngineLagged: (cb) => {
      lagCbs.add(cb);
      return () => lagCbs.delete(cb);
    },
    onCloudStatus: (cb) => {
      cloudStatusCbs.add(cb);
      return () => cloudStatusCbs.delete(cb);
    },
    onConnectorAccountStatus: (cb) => {
      connectorAccountStatusCbs.add(cb);
      return () => connectorAccountStatusCbs.delete(cb);
    },
    onOAuthStatus: (cb) => {
      oauthStatusCbs.add(cb);
      return () => oauthStatusCbs.delete(cb);
    },
    onIndexProgress: (cb) => {
      indexCbs.add(cb);
      return () => indexCbs.delete(cb);
    },
    onTerminalEvent: (cb) => {
      terminalCbs.add(cb);
      return () => terminalCbs.delete(cb);
    },
    onChangesUpdated: (cb) => {
      changesCbs.add(cb);
      return () => changesCbs.delete(cb);
    },
    onCustomizationsChanged: (cb) => {
      customizationsCbs.add(cb);
      return () => customizationsCbs.delete(cb);
    },
    onNotebookChanged: (cb) => {
      notebookCbs.add(cb);
      return () => notebookCbs.delete(cb);
    },
    onPluginsChanged: (cb) => {
      pluginsChangedCbs.add(cb);
      return () => pluginsChangedCbs.delete(cb);
    },
    onPluginToolAsks: (cb) => {
      pluginAskCbs.add(cb);
      return () => pluginAskCbs.delete(cb);
    },
    onGitChanged: (cb) => {
      gitChangedCbs.add(cb);
      return () => gitChangedCbs.delete(cb);
    },
    onTasksUpdated: (cb) => {
      tasksCbs.add(cb);
      return () => tasksCbs.delete(cb);
    },
    onBackgroundUpdated: (cb) => {
      backgroundCbs.add(cb);
      return () => backgroundCbs.delete(cb);
    },
    onSimulatorsUpdated: (cb) => {
      simulatorsCbs.add(cb);
      return () => simulatorsCbs.delete(cb);
    },
    onTrainingUpdated: (cb) => {
      trainingCbs.add(cb);
      return () => trainingCbs.delete(cb);
    },
    onTodosUpdated: (cb) => {
      todoCbs.add(cb);
      return () => todoCbs.delete(cb);
    },
    onWorkflowsUpdated: (cb) => {
      workflowCbs.add(cb);
      return () => workflowCbs.delete(cb);
    },
    onImageChanged: (cb) => {
      imageCbs.add(cb);
      return () => imageCbs.delete(cb);
    },
    onLinuxImageChanged: (cb) => {
      linuxImageCbs.add(cb);
      return () => linuxImageCbs.delete(cb);
    },
    onFleetAllocation: (cb) => {
      allocationCbs.add(cb);
      return () => allocationCbs.delete(cb);
    },
    onRunnersChanged: (cb) => {
      runnerCbs.add(cb);
      return () => runnerCbs.delete(cb);
    },
    onGithubSetupChanged: (cb) => {
      githubSetupCbs.add(cb);
      return () => githubSetupCbs.delete(cb);
    },
    onLimitsUpdated: (cb) => {
      limitsUpdatedCbs.add(cb);
      return () => limitsUpdatedCbs.delete(cb);
    },
    onDownloadsUpdated: (cb) => {
      downloadsUpdatedCbs.add(cb);
      return () => downloadsUpdatedCbs.delete(cb);
    },
    onModelsUpdated: (cb) => {
      modelsUpdatedCbs.add(cb);
      return () => modelsUpdatedCbs.delete(cb);
    },
    // A browser tab has no OS handing it `nekko-agent://` URLs, so this is the
    // honest implementation rather than a missing one.
    onDeepLink: () => () => {},
    onVoiceLockStop: () => () => {},
    onUpdateEvent: (cb) => {
      // Poll the server version; emit 'available' once it differs from load.
      let stopped = false;
      const tick = async () => {
        if (stopped) return;
        try {
          const info = (await call(IpcChannels.appInfo)) as AppInfo;
          if (loadVersion === null) loadVersion = info.version;
          else if (info.version !== loadVersion) {
            cb({ state: 'available', currentVersion: loadVersion, version: info.version, notesUrl: RELEASE_NOTES_URL, edition: 'web' });
          }
        } catch {
          /* server momentarily unreachable */
        }
      };
      void tick();
      const timer = setInterval(tick, 60000);
      return () => {
        stopped = true;
        clearInterval(timer);
      };
    },
  };
}

/** Install the web client only if no Electron preload bridge already set window.nekko. */
export function ensureNekko(): void {
  if (!(window as any).nekko) {
    (window as any).nekko = makeWebClient();
  }
}
