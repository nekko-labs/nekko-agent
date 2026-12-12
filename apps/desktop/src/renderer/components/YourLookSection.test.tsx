import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CloudStatus, Customizations } from '@nekko-agent/shared';
import { LOOK_FIELDS, YourLookRows, lookSyncs, nextDeviceOnly } from './YourLookSection.js';
import { Toggle } from './primitives/Toggle.js';

const doc = (deviceOnly: Customizations['deviceOnly'] = []): Customizations => ({
  format: 1,
  pieces: null,
  theme: { mode: null, preset: null, accent: null, accent2: null, fontSans: null, fontMono: null, textScale: null },
  nav: { order: null, views: null },
  placements: {},
  deviceOnly,
} as Customizations);

const html = (d: Customizations, syncs = true) => renderToStaticMarkup(<YourLookRows doc={d} syncs={syncs} busy={false} onFollow={() => {}} />);

/** The rows' switches, from the element tree (SettingRow holds each in `control`). */
function toggles(d: Customizations, onFollow: (f: Customizations['deviceOnly'][number], v: boolean) => void) {
  const tree = YourLookRows({ doc: d, syncs: true, busy: false, onFollow }) as React.ReactElement<{ children: React.ReactNode }>;
  const found: React.ReactElement<React.ComponentProps<typeof Toggle>>[] = [];
  // Children.forEach flattens the mapped rows.
  React.Children.forEach(tree.props.children, (row) => {
    const control = React.isValidElement<{ control?: React.ReactNode }>(row) ? row.props.control : null;
    if (React.isValidElement<React.ComponentProps<typeof Toggle>>(control) && control.type === Toggle) found.push(control);
  });
  return found;
}

describe('Settings > Look and layout > Your look (#4335)', () => {
  it('has one switch per part of the look, all following by default', () => {
    const out = html(doc());
    for (const { field, title } of LOOK_FIELDS) {
      expect(out).toContain(`data-look-field="${field}"`);
      expect(out).toContain(title);
    }
    expect(out.match(/aria-checked="true"/g)).toHaveLength(4);
    expect(out).toContain('Follows your other computers.');
    expect(out).not.toContain('data-your-look-pinned');
  });

  it('says a part set differently when this computer joined stays here', () => {
    const out = html(doc(['theme']));
    expect(out).toContain('data-your-look-pinned');
    expect(out).toContain('One part was set differently here when this computer joined Sync, so it stays on this computer.');
    expect(out).toContain('This computer only.');
    expect(out.match(/aria-checked="true"/g)).toHaveLength(3);
    expect(html(doc(['theme', 'nav']))).toContain('Some parts were set differently here');
  });

  it('without sync, says what will follow and gives no note', () => {
    const out = html(doc(['theme']), false);
    expect(out).toContain('Will follow your other computers.');
    expect(out).not.toContain('data-your-look-pinned');
  });

  it('a switch follows again or keeps the part on this computer', () => {
    const onFollow = vi.fn();
    const [, theme] = toggles(doc(['theme']), onFollow);
    expect(theme.props.label).toBe('Theme and text follows your other computers');
    expect(theme.props.value).toBe(false);
    theme.props.onChange(true);
    expect(onFollow).toHaveBeenCalledWith('theme', true);
    expect(nextDeviceOnly(['theme', 'nav'], 'theme', true)).toEqual(['nav']);
    expect(nextDeviceOnly(['nav'], 'pieces', false)).toEqual(['nav', 'pieces']);
    expect(nextDeviceOnly(['nav'], 'nav', false)).toEqual(['nav']);
  });

  it('the look syncs only when signed in, Sync is on and Your look is on', () => {
    const s = (sync: Partial<NonNullable<CloudStatus['sync']>> | null, signedIn = true) => ({ signedIn, sync } as CloudStatus);
    expect(lookSyncs(s({ enabled: true, kinds: { chats: true, library: true, prefs: true } }))).toBe(true);
    expect(lookSyncs(s({ enabled: true, kinds: { chats: true, library: true, prefs: false } }))).toBe(false);
    expect(lookSyncs(s({ enabled: false, kinds: { chats: true, library: true, prefs: true } }))).toBe(false);
    expect(lookSyncs(s({ enabled: true, kinds: { chats: true, library: true, prefs: true } }, false))).toBe(false);
    expect(lookSyncs(null)).toBe(false);
  });
});
