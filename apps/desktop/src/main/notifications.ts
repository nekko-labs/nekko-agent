import { IpcChannels, IpcEvents, safetyExitNotice, type AgentEvent, type AppSettings, type RemoteAutomationsChange, type RemoteSafetyExit, type WorkflowsSnapshot } from '@nekko-agent/shared';
import { decideNotification, noticeWanted, FLEET_SETUP_LINK, decideReminderNotice, decideRunNotice, runNoticeKey, fleetSetupNotice, phoneAutomationsNotice, type Notice } from '../notificationPolicy.js';
import type { EngineEndpoint } from './engine-process.js';

export { createNativeNotificationPoster } from './nativeNotifications.js';

interface NotificationEngine {
  endpoint(): Promise<EngineEndpoint>;
  call<T>(channel: string, ...args: unknown[]): Promise<T>;
}

/** Main owns this connection, even with no renderer or a suspended page. */
export function startMainNotifications(
  engine: NotificationEngine,
  post: (notice: Notice) => void,
  makeSocket: (url: string) => WebSocket = url => new WebSocket(url),
  context: () => { windowHidden: boolean; visibleSessionId: string | null; visibleView?: string | null } = () => ({ windowHidden: true, visibleSessionId: null }),
  openLink: (url: string) => void = () => {},
): () => void {
  let disposed = false;
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let retry = 250;
  const recent = new Map<string, number>();
  // Runs that ended before this watcher started were someone else's news.
  const since = Date.now();
  const toldRuns = new Set<string>();

  const notify = async (event: AgentEvent) => {
    try {
      // Filter before making requests; token/text events must remain cheap.
      if (!decideNotification(event, { enabled: true, windowHidden: true, visibleSessionId: null, titleOf: () => undefined })) return;
      // Read authoritative settings for each notice, including changes from other clients.
      const settings = await engine.call<AppSettings>(IpcChannels.settingsGet);
      if (disposed || settings?.desktopNotifications === false) return;
      let title: string | undefined;
      try {
        title = (await engine.call<{ title?: string } | null>(IpcChannels.sessionGet, event.sessionId, { pictures: 'refs' }))?.title;
      } catch { /* A deleted chat can still report its final event. */ }
      if (disposed) return;
      // Focus alone is insufficient: another chat or a non-chat view may be showing.
      const notice = decideNotification(event, { enabled: true, ...context(), titleOf: () => title });
      if (!notice || !noticeWanted(notice.kind, settings)) return;
      const now = Date.now();
      for (const [key, time] of recent) if (time <= now - 5000) recent.delete(key);
      const key = `${notice.sessionId}:${notice.kind}`;
      if (recent.has(key)) return;
      post(notice);
      recent.set(key, now);
    } catch { /* Settings unavailable: do not bypass an opt-out. */ }
  };

  /** A finished workflow run, from the `workflows:updated` snapshot every change sends. */
  const notifyRuns = async (snapshot: WorkflowsSnapshot) => {
    const runs = Array.isArray(snapshot?.runs) ? snapshot.runs : [];
    const workflows = Array.isArray(snapshot?.workflows) ? snapshot.workflows : [];
    const fresh = runs.filter((r) => { const key = runNoticeKey(r, since); return key && !toldRuns.has(key); });
    if (!fresh.length) return;
    for (const r of fresh) toldRuns.add(runNoticeKey(r, since)!);
    try {
      const settings = await engine.call<AppSettings>(IpcChannels.settingsGet);
      if (disposed || settings?.desktopNotifications === false) return;
      const { windowHidden, visibleView } = context();
      for (const run of fresh) {
        const wf = workflows.find((w) => w.id === run.workflowId);
        if (!wf) continue;
        const notice = decideRunNotice(run, wf, { enabled: true, workflowsVisible: !windowHidden && visibleView === 'workflows' });
        if (notice && noticeWanted(notice.kind, settings)) post(notice);
      }
    } catch { /* Settings unavailable: do not bypass an opt-out. */ }
    // Keep the memory to runs still in the history.
    const kept = new Set(runs.map((r) => r.id));
    for (const id of toldRuns) if (!kept.has(id.split(':')[0]!)) toldRuns.delete(id);
  };

  /**
   * A phone's safety exit (SK-3/SK-4): always told, whatever the
   * notification switch says, since it is how the owner learns a phone
   * stopped remote access, signed out or quit the app. A click opens Settings.
   */
  const notifySafetyExit = (exit: RemoteSafetyExit) => {
    if (typeof exit?.at !== 'number' || exit.at < since - 60_000) return;
    const text = safetyExitNotice(exit);
    if (!text) return;
    const key = `safety:${exit.channel}:${exit.deviceId}:${exit.at}`;
    if (recent.has(key)) return;
    recent.set(key, Date.now());
    post({ sessionId: `safety:${exit.deviceId}`, kind: 'safety-exit', ...text, link: 'nekko-agent://settings' });
  };

  /** A fleet runner alert from nekkod (decision 0064); a click opens Settings, where Fleet management is. */
  const notifyFleetAlert = async (alert: { id?: unknown; title?: unknown; body?: unknown }) => {
    if (typeof alert?.id !== 'string' || typeof alert.title !== 'string' || typeof alert.body !== 'string') return;
    const key = `runner:${alert.id}`;
    if (recent.has(key)) return;
    recent.set(key, Date.now());
    try {
      const settings = await engine.call<AppSettings>(IpcChannels.settingsGet);
      if (disposed || settings?.desktopNotifications === false) return;
      post({ sessionId: key, kind: 'runner-alert', title: alert.title, body: alert.body, link: 'nekko-agent://settings' });
    } catch { /* Settings unavailable: do not bypass an opt-out. */ }
  };

  /** A to-do's reminder came due (todos.rs); a click opens Next up's To-dos. */
  const notifyReminder = async (reminder: { id?: unknown; remindAt?: unknown; title?: unknown; body?: unknown }) => {
    if (typeof reminder?.id !== 'string') return;
    const key = `todo:${reminder.id}:${String(reminder.remindAt ?? '')}`;
    if (recent.has(key)) return;
    recent.set(key, Date.now());
    try {
      const settings = await engine.call<AppSettings>(IpcChannels.settingsGet);
      if (disposed) return;
      const notice = decideReminderNotice(reminder, settings?.desktopNotifications !== false);
      if (notice) post(notice);
    } catch { /* Settings unavailable: do not bypass an opt-out. */ }
  };

  /** A phone asked to change automations (#5832): only the question, never the answers that follow it. */
  const notifyAutomationsAsk = async (change: RemoteAutomationsChange) => {
    if (change?.state !== 'asked' || typeof change.id !== 'string') return;
    try {
      const settings = await engine.call<AppSettings>(IpcChannels.settingsGet);
      if (disposed || settings?.desktopNotifications === false || !context().windowHidden) return;
      post(phoneAutomationsNotice(change));
    } catch { /* Settings unavailable: do not bypass an opt-out. */ }
  };

  /** A phone asked for Fleet setup here (#5794): open it when nobody is at the computer, else ask with a notification. */
  const showFleetSetup = async (asked: { id?: unknown; open?: unknown }) => {
    if (typeof asked?.id !== 'number') return;
    let shown = 'window';
    try {
      if (asked.open === true) openLink(FLEET_SETUP_LINK);
      else {
        const settings = await engine.call<AppSettings>(IpcChannels.settingsGet);
        if (disposed) return;
        shown = settings?.desktopNotifications === false ? 'muted' : 'notice';
        if (shown === 'notice') post(fleetSetupNotice());
      }
      await engine.call(IpcChannels.fleetSetupShown, asked.id, shown);
    } catch { /* No answer: the phone says it could not be shown. */ }
  };

  const schedule = () => {
    if (disposed) return;
    clearTimeout(timer);
    timer = setTimeout(() => { void connect(); }, retry);
    retry = Math.min(retry * 2, 5000);
  };
  const connect = async () => {
    try {
      // Resolve anew after every disconnect: engine restarts can change the port.
      const endpoint = await engine.endpoint();
      if (disposed) return;
      // `sessions=` (none): every chat's summary events (a turn's start, its
      // waits, its end) are all a notice needs; no chat's token stream.
      const ws = makeSocket(`${endpoint.url.replace(/^http/, 'ws')}/api/ws?sessions=&token=${encodeURIComponent(endpoint.token)}`);
      socket = ws;
      const disconnect = () => {
        if (socket !== ws) return;
        socket = null;
        clearTimeout(deadline);
        ws.close();
        schedule();
      };
      deadline = setTimeout(disconnect, 10000);
      ws.onopen = () => {
        if (disposed || socket !== ws) return;
        clearTimeout(deadline);
        retry = 250;
      };
      ws.onclose = disconnect;
      ws.onerror = disconnect;
      ws.onmessage = ({ data }) => {
        if (disposed || socket !== ws) return;
        try {
          const frame = JSON.parse(String(data));
          if (frame.channel === IpcEvents.agentEvent && frame.payload && typeof frame.payload.sessionId === 'string') {
            void notify(frame.payload as AgentEvent);
          } else if (frame.channel === IpcEvents.workflowsUpdated && frame.payload) {
            void notifyRuns(frame.payload as WorkflowsSnapshot);
          } else if (frame.channel === IpcEvents.remoteSafetyExit && frame.payload) {
            notifySafetyExit(frame.payload as RemoteSafetyExit);
          } else if (frame.channel === IpcEvents.remoteAutomationsChanged && frame.payload) {
            void notifyAutomationsAsk(frame.payload as RemoteAutomationsChange);
          } else if (frame.channel === IpcEvents.runnersFleetAlert && frame.payload) {
            void notifyFleetAlert(frame.payload);
          } else if (frame.channel === IpcEvents.fleetSetupAsked && frame.payload) {
            void showFleetSetup(frame.payload);
          } else if (frame.channel === IpcEvents.todosReminder && frame.payload) {
            void notifyReminder(frame.payload);
          }
        } catch { /* Ignore malformed or unrelated frames. */ }
      };
    } catch { schedule(); }
  };
  void connect();
  return () => {
    disposed = true;
    clearTimeout(timer);
    clearTimeout(deadline);
    const ws = socket;
    socket = null;
    ws?.close();
    recent.clear();
    toldRuns.clear();
  };
}

export function notificationLink(sessionId: string): string {
  return `nekko-agent://session/open?id=${encodeURIComponent(sessionId)}`;
}
