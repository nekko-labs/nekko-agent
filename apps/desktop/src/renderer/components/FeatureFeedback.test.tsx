// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no SMIL; the animated icons pause theirs.
Object.assign(SVGSVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });

const nekko = {
  feedbackSend: vi.fn(async (_message: string, _info: boolean, _shots?: unknown[], _origin?: object) => ({ ok: true })),
  updateSettings: vi.fn(async (patch: object) => ({ ...(useStore.getState().settings as object), ...patch })),
  telemetryCapture: vi.fn(async (_event: string, _props?: object) => null),
  createSession: vi.fn(),
};
(window as unknown as { nekko: object }).nekko = nekko;
const { useStore } = await import('../store.js');
const { FeatureFeedback, readRatings, readSent } = await import('./FeatureFeedback.js');
const { ConnectorRequest, connectorRequestNote, connectorRequestPrompt } = await import('./ConnectorRequest.js');
const { track } = await import('../usage.js');

let root: Root | undefined;
let host: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  useStore.setState({ settings: { telemetry: { enabled: true }, userName: 'Sam', userEmail: 'sam@example.com' } } as never);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root?.unmount()); host.remove(); vi.useRealTimers(); });

const render = async (node: React.ReactElement) => { await act(async () => { root!.render(node); }); };
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label || b.getAttribute('aria-label') === label)!;
const rated = () => nekko.telemetryCapture.mock.calls.filter((c) => c[0] === 'feature_rated').map((c) => c[1]);

describe('Like this feature?', () => {
  it('pops the thumb, asks why, sends the note by Send feedback and reports only fixed words', async () => {
    await render(<FeatureFeedback feature="what_i_did" source="next_up" label="What I did" />);
    expect(host.textContent).toContain('Like this feature?');
    await act(async () => { button('I like What I did').click(); });
    expect(button('I like What I did').getAttribute('aria-pressed')).toBe('true');
    expect(button('I like What I did').dataset.popped).toBeDefined();
    expect(host.textContent).toContain('What works for you?');
    const easy = [...host.querySelectorAll('label')].find((l) => l.textContent === 'Easy to use')!.querySelector('input')!;
    await act(async () => { easy.click(); });
    const note = host.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note, 'Love the weekly one');
      note.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { button('Send').click(); });
    expect(nekko.feedbackSend).toHaveBeenCalledWith('Good: What I did: Easy to use\n\nLove the weekly one', false, [], { source: 'next_up', feature: 'what_i_did', details: { kind: 'good', rating: 'up', reasons: ['easy'] } });
    expect(nekko.updateSettings).not.toHaveBeenCalled();
    expect(rated()).toEqual([{ feature: 'what_i_did', source: 'next_up', rating: 'up', reasons: 'easy', wrote: 'yes' }]);
    expect(JSON.stringify(nekko.telemetryCapture.mock.calls)).not.toContain('Love the weekly one');
    expect(host.textContent).toContain('Thanks for your feedback!');
    expect(readRatings()).toEqual({ what_i_did: 'up' });
    expect(readSent()).toEqual(['what_i_did']);
    await act(async () => { vi.advanceTimersByTime(2600); });
    expect(host.querySelector('[data-feature-feedback]')?.getAttribute('data-stage')).toBe('leaving');
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(host.querySelector('[data-feature-feedback]')).toBeNull();
    // Gone for good on this computer for that feature; other features still ask.
    act(() => root!.unmount());
    root = createRoot(host);
    await render(<><FeatureFeedback feature="what_i_did" source="next_up" label="What I did" /><FeatureFeedback feature="todos" source="next_up" label="To-dos" /></>);
    expect(host.querySelectorAll('[data-feature-feedback]')).toHaveLength(1);
    expect(host.querySelector('[data-feature-feedback]')!.getAttribute('data-feature-feedback')).toBe('todos');
  });

  it('with usage reports off, says Send turns them on, and Send does', async () => {
    useStore.setState({ settings: { telemetry: { enabled: false } } } as never);
    await render(<FeatureFeedback feature="notes" source="next_up" label="Notes" />);
    await act(async () => { button('I like Notes').click(); });
    expect(host.textContent).toContain('Sending turns on usage reports.');
    await act(async () => { button('Close').click(); });
    expect(rated()).toEqual([]);
    expect(nekko.updateSettings).not.toHaveBeenCalled();
    expect(host.querySelector('[data-feature-feedback]')).not.toBeNull();
    await act(async () => { vi.advanceTimersByTime(3000); });
    await act(async () => { button('I like Notes').click(); });
    await act(async () => { button('Send').click(); });
    expect(nekko.updateSettings).toHaveBeenCalledWith({ telemetry: expect.objectContaining({ enabled: true }) });
    expect(useStore.getState().settings?.telemetry?.enabled).toBe(true);
    expect(nekko.feedbackSend).toHaveBeenCalledWith('Good: Notes', false, [], { source: 'next_up', feature: 'notes', details: { kind: 'good', rating: 'up' } });
    expect(rated()).toEqual([{ feature: 'notes', source: 'next_up', rating: 'up', reasons: '', wrote: 'no' }]);
    expect(host.textContent).not.toContain('Sending turns on usage reports.');
  });

  it('with usage reports on, says nothing about them', async () => {
    await render(<FeatureFeedback feature="notes" source="next_up" label="Notes" />);
    await act(async () => { button('I like Notes').click(); });
    expect(host.textContent).not.toContain('usage reports');
  });

  it('Close keeps the thumb, sends no note, and still says thanks', async () => {
    await render(<FeatureFeedback feature="todos" source="next_up" label="To-dos" />);
    await act(async () => { button('I don’t like To-dos').click(); });
    expect(host.textContent).toContain('What isn’t working?');
    expect(host.textContent).toContain('Hard to use');
    await act(async () => { button('Close').click(); });
    expect(nekko.feedbackSend).not.toHaveBeenCalled();
    expect(rated()).toEqual([{ feature: 'todos', source: 'next_up', rating: 'down', reasons: '', wrote: 'no' }]);
    expect(host.textContent).toContain('Thanks for your feedback!');
    // Close sent no note, so the line comes back to ask again.
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(host.textContent).toContain('Like this feature?');
    expect(readSent()).toEqual([]);
  });

  it('reports a thumb left open when the feature goes away', async () => {
    await render(<FeatureFeedback feature="notes" source="next_up" label="Notes" />);
    await act(async () => { button('I like Notes').click(); });
    act(() => root!.unmount());
    root = undefined;
    expect(rated()).toEqual([{ feature: 'notes', source: 'next_up', rating: 'up', reasons: '', wrote: 'no' }]);
  });
});

describe('usage', () => {
  it('sends fixed words only while reports are on', () => {
    track('next_up', 'viewed', 'brief');
    expect(nekko.telemetryCapture).toHaveBeenCalledWith('feature_used', { feature: 'next_up', action: 'viewed', detail: 'brief' });
    useStore.setState({ settings: { telemetry: { enabled: false } } } as never);
    track('todos', 'added');
    expect(nekko.telemetryCapture).toHaveBeenCalledTimes(1);
  });
});

describe('Request a connector', () => {
  it('offers the agent first, and the form sends the request by Send feedback', async () => {
    await render(<ConnectorRequest />);
    const buttons = [...host.querySelectorAll('button')].map((b) => b.textContent);
    expect(buttons.slice(0, 2)).toEqual(['Ask an agent to help', 'Fill in a form']);
    await act(async () => { button('Fill in a form').click(); });
    const name = host.querySelector('input:not([type])') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'TickTick');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const tasks = [...host.querySelectorAll('label')].find((l) => l.textContent === 'Read my tasks or to-dos')!.querySelector('input')!;
    await act(async () => { tasks.click(); });
    await act(async () => { button('Send request').click(); });
    expect(nekko.feedbackSend).toHaveBeenCalledWith(expect.stringContaining('Needs improvement: Connector request: TickTick'), false, [], { source: 'connectors', feature: 'connector_request', details: { kind: 'improve', reasons: ['tasks'] } });
    expect(nekko.feedbackSend.mock.calls[0][0]).toContain('What it should do: Read my tasks or to-dos');
    expect(nekko.feedbackSend.mock.calls[0][0]).toContain('Email (optional, feedback replies only): sam@example.com');
    expect(host.textContent).toContain('Your request for TickTick is on its way');
  });

  it('writes the agent a prompt that fills the form in, and a note without contact when switched off', () => {
    expect(connectorRequestPrompt()).toContain('Service:\nWhat it should do:\nSign-in:\nAPI docs:');
    expect(connectorRequestPrompt()).toContain('Do not send it anywhere yourself.');
    expect(connectorRequestNote('Evernote', ['notes'], '', {})).toBe('Needs improvement: Connector request: Evernote\n\nWhat it should do: Read my notes or documents');
  });
});
