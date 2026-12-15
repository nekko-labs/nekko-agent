// Synthetic transcript only: no host, provider, settings or network access.
// A thinking step (its icon out in the gutter), a tool group, then the live
// reply status row, inside the transcript's 30px gutter.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ActivityGroup } from '../src/renderer/components/agent-console/ActivityGroup';
import { ReplyStatus } from '../src/renderer/components/agent-console/ReplyStatus';
import { ThoughtIcon } from '../src/renderer/icons';
import '../src/renderer/styles.css';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
const items = [{ kind: 'tool', call: { id: 't1', name: 'bash', input: { command: "sed -n '236,262p' crates/nekko-store/src/write.rs" } }, result: { content: 'ok' }, startedAt: 1000, endedAt: 1100 }];
createRoot(document.getElementById('root')!).render(
  <main style={{ padding: '24px 30px', background: 'var(--surface)', color: 'var(--ink)', minHeight: '100vh' }}>
    <div className="space-y-3">
      <div className="msg-ai text-sm" data-voice="working"><ThoughtIcon className="msg-voice-icon" />Now the daemon store: accept and keep savedModeId.</div>
      <ActivityGroup items={items as never} streaming={false} />
    </div>
    <ReplyStatus streaming status="Tools finished · Nekko is checking under the couch" elapsed={42} tps={0} out={0} last={null} iconState="thinking" />
  </main>,
);
