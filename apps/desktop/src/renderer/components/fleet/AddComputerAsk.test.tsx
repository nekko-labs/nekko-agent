// @vitest-environment jsdom
import { act, createElement, type ReactElement } from 'react';
import type { AppSettings } from '@nekko-agent/shared';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { declineFleetAsk, fleetAskDue, postponeFleetAsk, setFleetAskOrgs, useFleetAsk } from '../../fleetAsk.js';
import { useStore } from '../../store.js';
import { AddComputerAskView, AddComputerDialog } from './AddComputerAsk.js';

const org = (id: string, over = {}) => ({ id, name: id, hasKey: true, sharing: false, ...over });
const due = () => fleetAskDue(useFleetAsk.getState()).map((o) => o.id);

beforeEach(() => {
  localStorage.clear();
  useFleetAsk.setState({ account: '', orgs: [], declined: [], failed: [] });
});

describe('asking to add this computer', () => {
  it('asks for each organization this computer could join and has not', () => {
    setFleetAskOrgs('sam@example.com', [org('new'), org('shared', { sharing: true }), org('no-key', { hasKey: false })]);
    expect(due()).toEqual(['new']);
    // Its key arrived: now it can be asked.
    setFleetAskOrgs('sam@example.com', [org('no-key')]);
    expect(due()).toEqual(['no-key']);
    setFleetAskOrgs('', []);
    expect(due()).toEqual([]);
  });

  it('keeps a no for that account and organization only', () => {
    setFleetAskOrgs('sam@example.com', [org('a'), org('b')]);
    declineFleetAsk(['a']);
    expect(due()).toEqual(['b']);
    expect(localStorage.getItem('nekko.fleetAsk.declined')).toContain('|a');
    setFleetAskOrgs('kim@example.com', [org('a')]);
    expect(due()).toEqual(['a']);
  });

  it('asks again the next time the app opens when adding failed', () => {
    setFleetAskOrgs('sam@example.com', [org('a'), org('b')]);
    postponeFleetAsk('a');
    expect(due()).toEqual(['b']);
    expect(localStorage.getItem('nekko.fleetAsk.declined')).toBeNull();
    useFleetAsk.setState({ failed: [] });
    expect(due()).toEqual(['a', 'b']);
  });
});

describe('the question', () => {
  let root: Root;
  let host: HTMLElement;
  const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement;
  const render = (element: ReactElement) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    act(() => root.render(element));
  };
  const show = (orgs: { id: string; name: string }[], onAnswer: (add: string[]) => void) =>
    render(createElement(AddComputerAskView, { orgs, onAnswer }));
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

  it('names the one organization, and starts on Not now', async () => {
    const answers: string[][] = [];
    show([{ id: 'a', name: 'Acme' }], (add) => answers.push(add));
    expect(document.querySelector('h2')?.textContent).toBe('Add this computer to Acme?');
    await vi.waitFor(() => expect(document.activeElement).toBe(button('Not now')));
    act(() => button('Not now').click());
    act(() => button('Add this computer').click());
    expect(answers).toEqual([[], ['a']]);
  });

  it('does not save a decline when Escape is pressed during an Add that fails', async () => {
    const { settings, pushToast } = useStore.getState();
    let rejectRequest!: (error: Error) => void;
    const request = new Promise<never>((_, reject) => { rejectRequest = reject; });
    const fleetSetSharing = vi.fn(() => request);
    vi.stubGlobal('nekko', { fleetSetSharing });
    useStore.setState({ settings: {} as AppSettings, pushToast: vi.fn(() => '') });
    setFleetAskOrgs('sam@example.com', [org('a')]);
    render(createElement(AddComputerDialog));
    try {
      act(() => button('Add this computer').click());
      expect(fleetSetSharing).toHaveBeenCalledWith('a', true);
      expect(button('Not now').disabled).toBe(true);
      act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      await act(async () => rejectRequest(new Error('Offline')));

      expect(document.querySelector('[data-add-computer]')).toBeNull();
      expect(localStorage.getItem('nekko.fleetAsk.declined')).toBe('[]');
      // Starting the app again clears the in-memory postponement, not saved declines.
      act(() => useFleetAsk.setState({ failed: [] }));
      expect(document.querySelector('[data-add-computer]')).not.toBeNull();
    } finally {
      act(() => useStore.setState({ settings, pushToast }));
    }
  });

  it('with several, adds only the ones picked', () => {
    const answers: string[][] = [];
    show([{ id: 'a', name: 'Acme' }, { id: 'b', name: 'Birch' }], (add) => answers.push(add));
    expect(button('Add this computer').disabled).toBe(true);
    act(() => document.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1]!.click());
    act(() => button('Add this computer').click());
    expect(answers).toEqual([['b']]);
  });
});
