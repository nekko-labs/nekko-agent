import { describe, expect, it, vi } from 'vitest';
import { ACCOUNT_PANELS, settingsPageOf } from '../components/settingsPanels.js';
import { activeGroup, groupSection, SETTINGS_GROUPS } from './SettingsView.js';

vi.mock('../chrome.js', () => ({ hasAppChrome: false }));
vi.mock('../store.js', () => ({ useStore: Object.assign(() => ({}), { getState: () => ({ setView: () => {} }) }) }));

/** A scroller whose groups sit at the given viewport tops (scroller top is 0). */
function scroller(tops: number[], atBottom = false) {
  const groups = tops.map((top, i) => ({ dataset: { settingsGroup: SETTINGS_GROUPS[i].id }, getBoundingClientRect: () => ({ top }) }));
  return {
    scrollTop: atBottom ? 900 : 100, clientHeight: 100, scrollHeight: 1000,
    getBoundingClientRect: () => ({ top: 0 }),
    querySelectorAll: () => groups,
  } as unknown as HTMLElement;
}

describe('Settings section nav', () => {
  it('puts Account first, unlabelled, and holds everything that is yours in it', () => {
    expect(SETTINGS_GROUPS[0].id).toBe('account');
    expect(groupSection(SETTINGS_GROUPS[0])).toBeUndefined();
    for (const id of ACCOUNT_PANELS) {
      expect(SETTINGS_GROUPS.map((g) => g.id)).not.toContain(id);
      expect(settingsPageOf(id)).toBe('account');
    }
    expect(settingsPageOf('general')).toBe('general');
    // Notifications was a panel of General.
    expect(settingsPageOf('notify')).toBe('notifications');
  });

  it('files the rest under Nekko Agent, then Privacy and devices', () => {
    const under = (label: string) => SETTINGS_GROUPS.filter((g) => groupSection(g) === label).map((g) => g.label);
    expect(under('Nekko Agent')).toEqual(['General', 'Notifications', 'Look and layout', 'Agents', 'Git', 'Connectors and tools']);
    expect(under('Privacy and devices')).toEqual(['Safety', 'Phone and computers', 'System', 'Developer']);
    // Each label's groups sit together, so the rail draws each label once.
    const sections = SETTINGS_GROUPS.map(groupSection).filter(Boolean);
    expect(sections.filter((s, i) => s !== sections[i - 1])).toEqual(['Nekko Agent', 'Privacy and devices']);
  });

  it('still answers to the pages that are panels now', () => {
    const pages = SETTINGS_GROUPS.map((g) => g.id);
    for (const [old, page] of [['server', 'connectors'], ['tools', 'connectors'], ['connections', 'safety'], ['computers', 'phone']]) {
      expect(pages).not.toContain(old);
      expect(settingsPageOf(old)).toBe(page);
      expect(pages).toContain(page);
    }
  });

  it('while searching, picks the last group whose top has scrolled past the top', () => {
    expect(activeGroup(scroller([-400, 10, 300]))).toBe('usage');
    expect(activeGroup(scroller([-500, -400, 10, 300]))).toBe('general');
    expect(activeGroup(scroller([0, 200, 400]))).toBe('account');
  });

  it('while searching, picks the last group once scrolled to the bottom, even if it is short', () => {
    expect(activeGroup(scroller([-950, -800, -500, -200, 80], true))).toBe('customize');
  });
});

describe('openSettingsGroup', () => {
  it('leaves its target for Settings once and tells a mounted page', async () => {
    const events: string[] = [];
    vi.stubGlobal('window', { dispatchEvent: (e: Event) => events.push(e.type) });
    const { openSettingsGroup, takeSettingsTarget, SETTINGS_TARGET_EVENT } = await import('../settingsIndex.js');
    openSettingsGroup('simple');
    expect(events).toEqual([SETTINGS_TARGET_EVENT]);
    expect(takeSettingsTarget()).toBe('simple');
    expect(takeSettingsTarget()).toBeNull();
    vi.unstubAllGlobals();
  });
});
