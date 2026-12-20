import React, { useState } from 'react';
import { feedbackNote, includeContactLabel, savedFeedbackContact, sentFeedbackContact } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { track } from '../usage.js';
import { Group } from './primitives/index.js';
import { Toggle } from './primitives/Toggle.js';

/** What a requested connector should do: fixed words, so the request reads the same for everyone. */
export const CONNECTOR_NEEDS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'tasks', label: 'Read my tasks or to-dos' },
  { id: 'notes', label: 'Read my notes or documents' },
  { id: 'write', label: 'Create or update things' },
  { id: 'search', label: 'Search it from a chat' },
];

/**
 * The prompt "Ask an agent to help" starts a chat with: the agent asks what
 * the person needs, looks the service's API up, and writes the request out
 * for the form. It sends nothing itself.
 */
export function connectorRequestPrompt(): string {
  return [
    'Help me request a new connector for Nekko Agent.',
    '',
    'First ask me, one or two questions at a time: which service or app it is, what Nekko should read from it (tasks, notes, documents, messages…), whether it should also create or change things there, and which account or plan I use.',
    'Then look up how it can be reached: its official API (or, for an app on this computer such as Apple Notes, how other apps can read it), how sign-in works (OAuth, an API key, or nothing), the calls that cover what I described, and any limits or costs.',
    '',
    'Finish with a short request I can paste into Connectors > Request a connector > Fill in a form, in this shape:',
    'Service:',
    'What it should do:',
    'Sign-in:',
    'API docs:',
    'Notes:',
    '',
    'Do not send it anywhere yourself.',
  ].join('\n');
}

/** The note a request sends through Send feedback. */
export function connectorRequestNote(service: string, needs: string[], details: string, contact: { name?: string; email?: string }): string {
  const what = CONNECTOR_NEEDS.filter((n) => needs.includes(n.id)).map((n) => n.label);
  const body = [what.length ? `What it should do: ${what.join('; ')}` : '', details.trim()].filter(Boolean).join('\n\n');
  return feedbackNote('improve', `Connector request: ${service.trim()}`, body, contact);
}

/** Open a new chat with `prompt` waiting in its message box; nothing is sent. */
async function startChatWith(prompt: string): Promise<boolean> {
  const { activeSessionId: before, setView, newChat, seedComposer, pushToast } = useStore.getState();
  setView('command');
  try {
    await newChat();
  } catch (e) {
    pushToast('error', `Could not open a new chat: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
  const { activeSessionId } = useStore.getState();
  if (!activeSessionId || activeSessionId === before) {
    pushToast('info', 'Set up a model first, or fill in the form on the Connectors page.');
    return false;
  }
  seedComposer(activeSessionId, prompt, []);
  return true;
}

/**
 * Connectors > "Don't see yours?": ask for a connector we do not have. The
 * recommended way starts a chat whose agent helps work out the details; the
 * form sends the request straight away, through Send feedback.
 */
export function ConnectorRequest() {
  const settings = useStore((s) => s.settings);
  const [open, setOpen] = useState(false);
  const [service, setService] = useState('');
  const [needs, setNeeds] = useState<string[]>([]);
  const [details, setDetails] = useState('');
  const [includeContact, setIncludeContact] = useState(true);
  const [state, setState] = useState<'editing' | 'sending' | 'sent'>('editing');
  const contact = savedFeedbackContact(settings);
  const contactLabel = includeContactLabel(contact);

  const ask = async () => {
    track('connector_request', 'agent_started');
    await startChatWith(connectorRequestPrompt());
  };
  const copy = () => {
    track('connector_request', 'prompt_copied');
    void navigator.clipboard.writeText(connectorRequestPrompt()).then(() => useStore.getState().pushToast('info', 'Prompt copied.'));
  };
  const send = async () => {
    setState('sending');
    try {
      await window.nekko.feedbackSend(connectorRequestNote(service, needs, details, sentFeedbackContact(contact, includeContact)), false, [], { source: 'connectors', feature: 'connector_request', details: { kind: 'improve', ...(needs.length && { reasons: needs }) } });
      track('connector_request', 'sent');
      setState('sent');
    } catch (e) {
      setState('editing');
      useStore.getState().pushToast('error', `Could not send the request: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return <Group title="Don’t see yours?" data-connector-group="request">
    <div className="connector-request" data-connector-request>
      {state === 'sent' ? <p className="text-sm text-ink-soft" role="status">Thanks! Your request for {service.trim()} is on its way. We read every one.</p> : <>
        <p className="text-xs text-ink-soft">Ask for a connector. An agent can help you work out what it should do and how the service is reached, so your request is ready to build.</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-primary text-xs" data-testid="connector-request-agent" onClick={() => void ask()}>Ask an agent to help</button>
          <span className="text-2xs text-ink-faint">Recommended</span>
          <button type="button" className="btn btn-ghost text-xs" data-testid="connector-request-form" aria-expanded={open} onClick={() => { if (!open) track('connector_request', 'opened', 'form'); setOpen(!open); }}>Fill in a form</button>
          <button type="button" className="btn btn-ghost text-xs" data-testid="connector-request-copy" onClick={copy}>Copy the prompt</button>
        </div>
        {open && <form className="connector-request__form mt-3 flex max-w-xl flex-col gap-3" aria-label="Request a connector" onSubmit={(e) => { e.preventDefault(); if (service.trim()) void send(); }}>
          <label className="flex flex-col gap-1 text-xs font-medium">Service or app
            <input className="input text-sm" required maxLength={120} placeholder="TickTick, Apple Notes, Notion…" value={service} onChange={(e) => setService(e.target.value)} />
          </label>
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1 text-xs font-medium">What should it do?</legend>
            {CONNECTOR_NEEDS.map((n) => <label key={n.id} className="flex items-center gap-2 text-xs text-ink-soft">
              <input type="checkbox" checked={needs.includes(n.id)} onChange={() => setNeeds((x) => x.includes(n.id) ? x.filter((y) => y !== n.id) : [...x, n.id])} />{n.label}
            </label>)}
          </fieldset>
          <label className="flex flex-col gap-1 text-xs font-medium">Details (optional)
            <textarea className="input text-sm" rows={4} maxLength={3000} placeholder="Paste what the agent wrote, or add links to its API and anything else." value={details} onChange={(e) => setDetails(e.target.value)} />
          </label>
          {contactLabel && <div className="flex items-center justify-between gap-3 text-xs text-ink-soft">
            <span>{contactLabel} so we can tell you when it is ready</span>
            <Toggle value={includeContact} onChange={setIncludeContact} label={contactLabel} />
          </div>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-ghost text-xs" onClick={() => setOpen(false)}>Cancel</button>
            <button type="submit" className="btn btn-primary text-xs" disabled={!service.trim() || state === 'sending'}>{state === 'sending' ? 'Sending…' : 'Send request'}</button>
          </div>
        </form>}
      </>}
    </div>
  </Group>;
}
