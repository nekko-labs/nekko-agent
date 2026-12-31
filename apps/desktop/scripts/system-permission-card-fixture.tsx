import React from 'react';
import { createRoot } from 'react-dom/client';
import type { SystemPermissionAsk } from '@nekko-agent/shared';
import { ApprovalBar } from '../src/renderer/components/agent-console/ApprovalBar.js';
import '../src/renderer/styles.css';

// Each step of the system permission card, as docked above the message box.
// No bridge, network or real data.
const command = 'osascript -e \'tell application "Pages"\' -e \'export front document to file "contract.pdf" as PDF\' -e \'end tell\'';
const steps: [string, Partial<SystemPermissionAsk>, Record<string, unknown>][] = [
  ['ask', { phase: 'ask' }, { command }],
  ['ahead', { phase: 'ask', reason: 'To export the contract as a PDF.' }, { app: 'Pages' }],
  ['macos', { phase: 'macos' }, { command }],
  ['off', { phase: 'off' }, { command }],
  ['settings', { phase: 'settings' }, { command }],
];
createRoot(document.getElementById('root')!).render(
  <main className="min-h-screen bg-paper p-5 text-ink">
    {steps.map(([id, ask, input]) => (
      <div key={id} data-step={id} className="mb-5">
        <ApprovalBar docked approval={{ call: { id, name: 'bash', input }, reason: '', severity: 'medium', systemPermission: { kind: 'control_app', phase: 'ask', app: 'Pages', ...ask } }} onDecide={async () => undefined} />
      </div>
    ))}
  </main>,
);
