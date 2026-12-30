import { afterEach, describe, expect, it, vi } from 'vitest';
import { IpcChannels, IpcEvents } from '@nekko-agent/shared';
import { notificationLink, startMainNotifications } from './notifications.js';

class Socket {
  onopen?: () => void;
  onclose?: () => void;
  onerror?: () => void;
  onmessage?: (e: { data: string }) => void;
  close = vi.fn();
  event(payload: unknown) { this.onmessage?.({ data: JSON.stringify({ channel: IpcEvents.agentEvent, payload }) }); }
  workflows(payload: unknown) { this.onmessage?.({ data: JSON.stringify({ channel: IpcEvents.workflowsUpdated, payload }) }); }
}
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const done = { type: 'done', sessionId: 'a', messageId: 'm' };
const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).forEach(off => off()); vi.useRealTimers(); });

type Context = () => { windowHidden: boolean; visibleSessionId: string | null; visibleView?: string | null };
function setup(context: Context = () => ({ windowHidden: true, visibleSessionId: null })) {
  vi.useFakeTimers();
  let enabled: boolean | undefined;
  const endpoint = vi.fn().mockResolvedValue({ url: 'http://127.0.0.1:123', token: 'a b' });
  const call = vi.fn(async (channel: string) => channel === IpcChannels.settingsGet ? { desktopNotifications: enabled } : { title: 'Parser' });
  const sockets: Socket[] = [];
  const urls: string[] = [];
  const post = vi.fn();
  const openLink = vi.fn();
  cleanups.push(startMainNotifications({ endpoint, call: call as any }, post, url => {
    urls.push(url);
    const socket = new Socket(); sockets.push(socket);
    return socket as unknown as WebSocket;
  }, context, openLink));
  return { endpoint, call, sockets, urls, post, openLink, enable: (value: boolean | undefined) => { enabled = value; } };
}

describe('main desktop notifications', () => {
  it('tells the owner about a phone’s safety exit even with notifications off, once', async () => {
    const s = setup(); await flush(); s.sockets[0].onopen?.();
    s.enable(false);
    const exit = { channel: 'remote:stop', deviceId: 'p1', name: 'Philip’s iPhone', at: Date.now() };
    const frame = { data: JSON.stringify({ channel: IpcEvents.remoteSafetyExit, payload: exit }) };
    s.sockets[0].onmessage?.(frame); s.sockets[0].onmessage?.(frame); await flush();
    expect(s.post).toHaveBeenCalledTimes(1);
    expect(s.post).toHaveBeenCalledWith(expect.objectContaining({ kind: 'safety-exit', title: 'Remote access was stopped', link: 'nekko-agent://settings' }));
    expect(s.post.mock.calls[0][0].body).toContain('from Philip’s iPhone at');
    // One from before this watcher started is old news.
    s.sockets[0].onmessage?.({ data: JSON.stringify({ channel: IpcEvents.remoteSafetyExit, payload: { ...exit, at: 1 } }) }); await flush();
    expect(s.post).toHaveBeenCalledTimes(1);
  });

  it('tells when a phone asks to change automations and the window is away, not when it is answered', async () => {
    let windowHidden = true;
    const s = setup(() => ({ windowHidden, visibleSessionId: null })); await flush(); s.sockets[0].onopen?.();
    const say = async (state: string) => {
      s.sockets[0].onmessage?.({ data: JSON.stringify({ channel: IpcEvents.remoteAutomationsChanged, payload: { id: 'p1', name: 'Philip’s iPhone', state } }) });
      await flush();
    };
    await say('asked');
    expect(s.post).toHaveBeenCalledTimes(1);
    expect(s.post.mock.calls[0][0]).toMatchObject({ kind: 'phone-automations', title: 'Let Philip’s iPhone change automations?' });
    await say('allowed'); await say('declined');
    windowHidden = false;
    await say('asked');
    windowHidden = true; s.enable(false);
    await say('asked');
    expect(s.post).toHaveBeenCalledTimes(1);
  });

  it('tells about a fleet runner alert once, and not with notifications off', async () => {
    const s = setup(); await flush(); s.sockets[0].onopen?.();
    const alert = { id: 'error:o1/d2/office', title: 'A CI runner needs attention', body: 'CI runner office on Office mini stopped with an error.' };
    const frame = { data: JSON.stringify({ channel: IpcEvents.runnersFleetAlert, payload: alert }) };
    s.sockets[0].onmessage?.(frame); s.sockets[0].onmessage?.(frame); await flush();
    expect(s.post).toHaveBeenCalledTimes(1);
    expect(s.post).toHaveBeenCalledWith({ sessionId: 'runner:error:o1/d2/office', kind: 'runner-alert', title: alert.title, body: alert.body, link: 'nekko-agent://settings' });
    s.enable(false);
    s.sockets[0].onmessage?.({ data: JSON.stringify({ channel: IpcEvents.runnersFleetAlert, payload: { ...alert, id: 'offline:o1/d3' } }) }); await flush();
    expect(s.post).toHaveBeenCalledTimes(1);
  });

  it('tells a to-do reminder once per moment, even with the window in front, and not with notifications off', async () => {
    const s = setup(() => ({ windowHidden: false, visibleSessionId: null })); await flush(); s.sockets[0].onopen?.();
    const reminder = { id: 't1', remindAt: 1000, title: 'Call the dentist', body: 'Every week' };
    const frame = { data: JSON.stringify({ channel: IpcEvents.todosReminder, payload: reminder }) };
    s.sockets[0].onmessage?.(frame); s.sockets[0].onmessage?.(frame); await flush();
    expect(s.post).toHaveBeenCalledTimes(1);
    expect(s.post).toHaveBeenCalledWith({ sessionId: 'todo:t1', kind: 'reminder', title: 'Call the dentist', body: 'Every week', link: 'nekko-agent://next-up/todos' });
    // The same to-do's next time is a new reminder.
    s.sockets[0].onmessage?.({ data: JSON.stringify({ channel: IpcEvents.todosReminder, payload: { ...reminder, remindAt: 2000 } }) }); await flush();
    expect(s.post).toHaveBeenCalledTimes(2);
    s.enable(false);
    s.sockets[0].onmessage?.({ data: JSON.stringify({ channel: IpcEvents.todosReminder, payload: { ...reminder, remindAt: 3000 } }) }); await flush();
    expect(s.post).toHaveBeenCalledTimes(2);
  });

  it('shows Fleet setup a phone asked for: the window with nobody there, a notification otherwise, and says which', async () => {
    const s = setup(); await flush(); s.sockets[0].onopen?.();
    const ask = async (payload: unknown) => { s.sockets[0].onmessage?.({ data: JSON.stringify({ channel: IpcEvents.fleetSetupAsked, payload }) }); await flush(); };
    await ask({ id: 1, open: true });
    expect(s.openLink).toHaveBeenCalledExactlyOnceWith('nekko-agent://fleet/setup');
    expect(s.post).not.toHaveBeenCalled();
    expect(s.call).toHaveBeenLastCalledWith('fleet:setupShown', 1, 'window');
    await ask({ id: 2, open: false });
    expect(s.openLink).toHaveBeenCalledTimes(1);
    expect(s.post).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'fleet-setup', link: 'nekko-agent://fleet/setup' }));
    expect(s.call).toHaveBeenLastCalledWith('fleet:setupShown', 2, 'notice');
    s.enable(false);
    await ask({ id: 3, open: false });
    expect(s.post).toHaveBeenCalledTimes(1);
    expect(s.call).toHaveBeenLastCalledWith('fleet:setupShown', 3, 'muted');
  });

  it('subscribes directly with token, defaults on and deduplicates without any renderer', async () => {
    const s = setup(); await flush();
    expect(s.urls).toEqual(['ws://127.0.0.1:123/api/ws?sessions=&token=a%20b']);
    s.sockets[0].onopen?.();
    s.sockets[0].event(done); s.sockets[0].event(done); await flush();
    expect(s.post).toHaveBeenCalledTimes(1);
    expect(s.post).toHaveBeenCalledWith(expect.objectContaining({ kind: 'finished', body: 'Parser' }));
    await vi.advanceTimersByTimeAsync(5000);
    s.sockets[0].event(done); await flush();
    expect(s.post).toHaveBeenCalledTimes(2);
  });

  it('reads current opt-out, suppresses stops/relay events and posts errors/questions/approvals', async () => {
    const s = setup(); await flush(); s.sockets[0].onopen?.();
    s.enable(false); s.sockets[0].event(done); await flush(); expect(s.post).not.toHaveBeenCalled();
    s.enable(true);
    for (const message of ['Stopped', 'Aborted', 'This operation was aborted']) s.sockets[0].event({ type: 'error', sessionId: 'a', message });
    s.sockets[0].event({ ...done, relayOnly: true }); await flush();
    expect(s.call).toHaveBeenCalledTimes(1);
    s.sockets[0].event({ type: 'error', sessionId: 'a', message: 'Failed' });
    s.sockets[0].event({ type: 'question', sessionId: 'a', request: { callId: 'c', askedAt: 0, questions: [{ id: 'q', header: '', question: 'Which branch?', options: [] }] } });
    s.sockets[0].event({ type: 'tool_approval_required', sessionId: 'a', call: { id: 'c', name: 'bash', input: {} }, reason: 'Deletes files' });
    await flush();
    expect(s.post.mock.calls.map(([notice]) => notice.kind)).toEqual(['failed', 'question', 'approval']);
  });

  it('re-resolves endpoints on close/error and retries when the service is stopped', async () => {
    const s = setup(); await flush(); s.sockets[0].onopen?.();
    s.endpoint.mockRejectedValueOnce(new Error('stopped'));
    s.sockets[0].onerror?.(); s.sockets[0].onclose?.();
    await vi.advanceTimersByTimeAsync(250);
    s.endpoint.mockResolvedValue({ url: 'http://127.0.0.1:456', token: 'new' });
    await vi.advanceTimersByTimeAsync(500);
    expect(s.urls[1]).toBe('ws://127.0.0.1:456/api/ws?sessions=&token=new');
    expect(s.endpoint).toHaveBeenCalledTimes(3);
    // Late frames on a dead socket cannot create notices.
    s.sockets[0].event(done); await flush(); expect(s.post).not.toHaveBeenCalled();
  });

  it('times out stalled handshakes and cancels retries/late events on quit', async () => {
    const s = setup(); await flush();
    await vi.advanceTimersByTimeAsync(10250);
    expect(s.sockets).toHaveLength(2);
    cleanups.pop()!();
    s.sockets[1].event(done); s.sockets[1].onclose?.();
    await vi.advanceTimersByTimeAsync(30000);
    expect(s.sockets).toHaveLength(2);
    expect(s.post).not.toHaveBeenCalled();
    expect(s.sockets[1].close).toHaveBeenCalled();
  });

  it('fails closed if settings cannot be read, and tolerates a deleted session', async () => {
    const s = setup(); await flush(); s.sockets[0].onopen?.();
    s.call.mockRejectedValueOnce(new Error('offline'));
    s.sockets[0].event(done); await flush(); expect(s.post).not.toHaveBeenCalled();
    s.call.mockImplementation(async channel => { if (channel === IpcChannels.settingsGet) return {} as any; throw new Error('deleted'); });
    s.sockets[0].event(done); await flush();
    expect(s.post).toHaveBeenCalledWith(expect.objectContaining({ body: 'A chat' }));
  });

  it('suppresses only the currently visible focused session and does not dedupe suppressed notices', async () => {
    let context = { windowHidden: false, visibleSessionId: 'a' as string | null };
    const s = setup(() => context); await flush(); s.sockets[0].onopen?.();
    s.sockets[0].event(done); await flush(); expect(s.post).not.toHaveBeenCalled();
    context = { windowHidden: false, visibleSessionId: 'b' };
    s.sockets[0].event(done); await flush(); expect(s.post).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    context = { windowHidden: true, visibleSessionId: 'a' };
    s.sockets[0].event(done); await flush(); expect(s.post).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    context = { windowHidden: false, visibleSessionId: null };
    s.sockets[0].event(done); await flush(); expect(s.post).toHaveBeenCalledTimes(3);
  });

  it('encodes session IDs for click delivery', () => {
    expect(notificationLink('a/b ?')).toBe('nekko-agent://session/open?id=a%2Fb%20%3F');
  });

  it('tells each finished workflow run once, from the workflows snapshot', async () => {
    const s = setup(); await flush(); s.sockets[0].onopen?.();
    const started = Date.now();
    const wf = { id: 'w', name: 'Digest', notify: 'failure', steps: [{ id: 'a', name: 'Lint', kind: 'shell', run: 'x' }] };
    const old = { id: 'r0', workflowId: 'w', status: 'failure', triggerKind: 'schedule', startedAt: 1, endedAt: started - 1, steps: [] };
    const live = { id: 'r1', workflowId: 'w', status: 'running', triggerKind: 'schedule', startedAt: started, steps: [] };
    s.sockets[0].workflows({ workflows: [wf], runs: [live, old] }); await flush();
    expect(s.post).not.toHaveBeenCalled();
    const failed = { ...live, status: 'failure', endedAt: started + 5, steps: [{ stepId: 'a', status: 'failure', attempt: 1, startedAt: started, error: 'exit 1' }] };
    s.sockets[0].workflows({ workflows: [wf], runs: [failed, old] });
    s.sockets[0].workflows({ workflows: [wf], runs: [failed, old] }); await flush();
    expect(s.post).toHaveBeenCalledTimes(1);
    expect(s.post).toHaveBeenCalledWith(expect.objectContaining({ kind: 'run-failed', title: 'Digest stopped', link: 'nekko-agent://workflow/run?workflow=w&run=r1' }));
  });

  it('keeps workflow run notices quiet on the Workflows view and when notifications are off', async () => {
    let view: string | null = 'workflows';
    const s = setup(() => ({ windowHidden: false, visibleSessionId: null, visibleView: view })); await flush(); s.sockets[0].onopen?.();
    const wf = { id: 'w', name: 'Digest', steps: [] };
    const run = (id: string) => ({ id, workflowId: 'w', status: 'failure', triggerKind: 'schedule', startedAt: Date.now(), endedAt: Date.now() + 1, steps: [], message: 'boom' });
    s.sockets[0].workflows({ workflows: [wf], runs: [run('r1')] }); await flush();
    view = 'chat'; s.enable(false);
    s.sockets[0].workflows({ workflows: [wf], runs: [run('r2')] }); await flush();
    expect(s.post).not.toHaveBeenCalled();
    s.enable(true);
    s.sockets[0].workflows({ workflows: [wf], runs: [run('r3')] }); await flush();
    expect(s.post).toHaveBeenCalledWith(expect.objectContaining({ title: 'Digest stopped', body: 'It stopped before it was done.' }));
  });
});
