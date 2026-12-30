import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '@nekko-agent/shared';
import { InternetRecoverySetting, Toggle } from './SettingsView.js';

vi.mock('../chrome.js', () => ({ hasAppChrome: false }));
vi.mock('../store.js', () => ({ useStore: Object.assign(() => ({}), { getState: () => ({}) }) }));

describe('Internet restoration recovery', () => {
  it.each([undefined, false, null, 'true', 1, true])('enables recovery only for literal true (%s)', (value) => {
    const settings = { autoResumeOnInternetRestore: value } as unknown as AppSettings;
    const html = renderToStaticMarkup(<InternetRecoverySetting settings={settings} update={() => {}} />);
    expect(html).toContain(`aria-checked="${value === true}"`);
    expect(html).toContain('Off by default');
    expect(html).toContain('Additional provider usage may incur charges');
    expect(html).toContain('aria-describedby="internet-recovery-hint"');
    expect(html).toContain('Claude Agent and agent app chats get a new message.');
    expect(html).toContain('That is a new request to the provider.');
  });
  it.each([
    ['Automatically resume after internet restoration', 'autoResumeOnInternetRestore'],
    ['Automatically recover all agents', 'automaticRecovery'],
  ])('writes only the explicit opt-in for %s, without changing provider retry policy', (label, key) => {
    const update = vi.fn();
    const tree = InternetRecoverySetting({ settings: {} as AppSettings, update });
    const toggle = React.Children.toArray(tree.props.children)
      .filter((row): row is React.ReactElement<any> => React.isValidElement(row))
      .map(row => row.props.control)
      .find(control => control?.props['aria-label'] === label);
    expect(toggle.type).toBe(Toggle);
    toggle.props.onChange(true);
    expect(update).toHaveBeenLastCalledWith({ [key]: true });
    toggle.props.onChange(false);
    expect(update).toHaveBeenLastCalledWith({ [key]: false });
  });
});
