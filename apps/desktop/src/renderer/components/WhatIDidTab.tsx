import React, { useEffect, useState } from 'react';
import { useStore } from '../store.js';
import { QuietTabs } from './primitives/Quiet.js';
import { Markdown } from './Markdown.js';
import { isWriting, systemState, useAutomationTasks } from './SystemAutomations.js';
import { track } from '../usage.js';
import { WHAT_I_DID_PERIODS, findWhatIDid, latestSummary, summaryFileName, whatIDidTask, type WhatIDidPeriod } from '../whatIDid.js';

interface Written { text: string; at: number; sessionId: string }

/**
 * Next up's What I did: the summary a period's system automation wrote last,
 * with Refresh (run it now), Open chat, Copy and Save to computer. A period
 * with no automation yet offers to set one up, and says what that runs.
 */
export function WhatIDidTab({ onOpenChat }: { onOpenChat: (id: string) => void }) {
  const tasks = useAutomationTasks();
  const [period, setPeriod] = useState<WhatIDidPeriod>('day');
  const [written, setWritten] = useState<Partial<Record<WhatIDidPeriod, Written>>>({});
  const [busy, setBusy] = useState(false);
  const info = WHAT_I_DID_PERIODS.find((p) => p.id === period)!;
  const task = tasks ? findWhatIDid(tasks, period) : undefined;
  const writing = !!task && isWriting(task);
  const pushToast = useStore((s) => s.pushToast);

  // The newest summary, read from the run's chat once the run is over; one
  // under way keeps showing the last one until it is done.
  const sid = task?.lastSessionId;
  useEffect(() => {
    if (!sid || writing) return;
    let live = true;
    void window.nekko.getSession(sid).then((s) => {
      const found = latestSummary(s);
      if (live && found) setWritten((w) => ({ ...w, [period]: { ...found, sessionId: sid } }));
    }).catch(() => {});
    return () => { live = false; };
  }, [sid, writing, period, task?.lastRunAt, task?.nextRunAt]);

  const setUp = async () => {
    setBusy(true);
    try {
      await window.nekko.createTask(whatIDidTask(period));
      track('what_i_did', 'set_up', period);
      pushToast('info', `${info.title} is set up. Find it under Automations, System automations.`);
    } catch (e) {
      pushToast('error', `Could not set it up: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const summary = written[period];
  const copy = () => {
    track('what_i_did', 'copied', period);
    void navigator.clipboard.writeText(summary!.text).then(() => pushToast('info', 'Copied.'));
  };
  const save = () => {
    track('what_i_did', 'saved', period);
    const blob = new Blob([`# ${info.title}\n\n${summary!.text}\n`], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = summaryFileName(period, summary!.at);
    a.click();
    URL.revokeObjectURL(url);
  };
  const openSystem = () => { track('system_automations', 'opened', 'next_up'); useStore.setState({ systemAutomationsFocus: true }); useStore.getState().setView('workflows'); };

  return <div className="next-up__did" data-next-up-did>
    <QuietTabs label="Period" value={period} onChange={(p) => { track('what_i_did', 'viewed', p); setPeriod(p); }} items={WHAT_I_DID_PERIODS.map((p) => ({ value: p.id, label: p.label }))} />
    {tasks === null ? <p className="next-up__empty" role="status">Loading…</p>
      : !task ? <div className="next-up__did-setup" data-did-setup>
        <p className="next-up__para">Nekko Agent can write what you did in {info.span}, {info.every}, from your chats on this computer: what you worked on, what agents did for you, and what is still open.</p>
        <p className="next-up__did-note">It runs as a system automation with your default model, waits until you step away when that model is local, and leaves incognito chats out.</p>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void setUp()}>Set it up</button>
      </div>
      : <>
        <div className="next-up__did-bar">
          <span className="next-up__did-state" role="status">{writing ? 'Writing…' : systemState(task, Date.now())}</span>
          <button type="button" className="next-up__text-button" disabled={writing} onClick={() => { track('what_i_did', 'refreshed', period); void window.nekko.runTaskNow(task.id); }}>Refresh</button>
        </div>
        {summary ? <>
          <div className="next-up__did-summary"><Markdown text={summary.text} /></div>
          <div className="next-up__did-actions">
            <button type="button" className="next-up__text-button" onClick={() => { track('what_i_did', 'opened_chat', period); onOpenChat(summary.sessionId); }}>Open chat</button>
            <button type="button" className="next-up__text-button" onClick={copy}>Copy</button>
            <button type="button" className="next-up__text-button" onClick={save}>Save to computer</button>
          </div>
        </> : <p className="next-up__empty">{writing ? `Reading your chats from ${info.span}…` : task.status === 'paused' ? 'Paused before it wrote anything.' : 'Not written yet. It runs soon.'}</p>}
      </>}
    <p className="next-up__did-foot">
      <a href="#system-automations" className="next-up__link" onClick={(e) => { e.preventDefault(); openSystem(); }}>System automations</a> lists what Nekko Agent runs for you.
    </p>
  </div>;
}
