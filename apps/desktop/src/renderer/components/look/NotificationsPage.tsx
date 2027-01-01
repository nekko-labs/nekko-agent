import React, { useEffect, useState } from 'react';
import type { AppSettings } from '@nekko-agent/shared';
import { noticeWanted, type Notice } from '../../../notificationPolicy.js';
import { ChevronIcon } from '../../icons.js';
import { useAgentsView } from '../../agentsView.js';
import { densityOf } from '../../density.js';
import { useComposerStyle } from '../../composerPanel.js';
import { msg, tx, useTexts } from '../../texts.js';
import { Toggle } from '../../views/SettingsView.js';
import { SlideToggle } from '../library/SlideToggle.js';
import { NekkoAvatar } from '../Mascot.js';
import { SettingRow, SettingsSection } from '../SettingsSection.js';
import { LookPreview } from './LookPreview.js';
import './look.css';

type Level = 'all' | 'needed' | 'off';
const LEVELS: Record<Level, Partial<AppSettings>> = {
  all: { desktopNotifications: true, notifyWhenNeeded: false },
  needed: { desktopNotifications: true, notifyWhenNeeded: true },
  off: { desktopNotifications: false },
};

export const notificationLevel = (s: Pick<AppSettings, 'desktopNotifications' | 'notifyWhenNeeded'>): Level => (s.desktopNotifications === false ? 'off' : s.notifyWhenNeeded ? 'needed' : 'all');

/** One of each, in the words the real ones use (notificationPolicy.ts). */
const NOTICES: Array<{ kind: Notice['kind']; title: string; chat: string; rest?: string; ago: string }> = [
  { kind: 'approval', title: msg('Approval needed'), chat: msg('Fix the sign-in redirect'), rest: 'npm run deploy', ago: '1m' },
  { kind: 'question', title: msg('Nekko Agent has a question'), chat: msg('Plan the team offsite'), rest: msg('Which week?'), ago: '4m' },
  { kind: 'finished', title: msg('Reply finished'), chat: msg('Write the release notes'), ago: '9m' },
];

/** Settings > Notifications: the notifications you would get, and how many of them you want. */
export function NotificationsPage({ settings, update, active = true, onPhone }: { settings: AppSettings; /** This page is the one on screen. */ active?: boolean; update: (patch: Partial<AppSettings>) => unknown; onPhone: () => void }) {
  useTexts();
  const level = notificationLevel(settings);
  const view = useAgentsView();
  const box = useComposerStyle();
  const [phones, setPhones] = useState(0);
  // Settings keeps every page mounted, so read again each time this one is shown: a phone may have been paired since.
  useEffect(() => {
    if (!active) return;
    let live = true;
    void window.nekko.getRemoteStatus?.().then((r) => { if (live) setPhones(r?.devices?.filter((d) => !d.revoked).length ?? 0); }, () => {});
    return () => { live = false; };
  }, [active]);
  return (
    <div className="settings-hub">
      <SettingsSection bare id="notifications" title={tx('Notifications')}>
        <div className="notice-desk" data-notification-level={level}>
          <LookPreview settings={settings} look={{ density: densityOf(settings), view, box, scale: 100 }} />
          <div className="notice-list" aria-hidden="true">
            {NOTICES.map((n, i) => (
              <div key={n.kind} className="notice" data-on={noticeWanted(n.kind, settings)} style={{ '--i': i } as React.CSSProperties}>
                <NekkoAvatar size={32} stationary />
                <span><b>{tx(n.title)}</b><span>{tx(n.chat)}{n.rest ? `: ${n.rest === 'npm run deploy' ? n.rest : tx(n.rest)}` : ''}</span></span>
                <time>{n.ago}</time>
              </div>
            ))}
          </div>
          <p className="notice-none" data-on={level === 'off'} aria-hidden={level !== 'off'}>{tx('Nothing pops up. Chats still show what needs you.')}</p>
        </div>
        <SettingRow className="notice-level mt-(--q-group)" title={tx('Desktop notifications')}
          detail={level === 'all' ? tx('When a chat you are not looking at finishes, fails or needs you.') : level === 'needed' ? tx('Approvals, questions and failures. Not finished replies.') : undefined}
          control={<SlideToggle label={tx('Desktop notifications')} value={level} onChange={(l) => void update(LEVELS[l])}
            options={[{ id: 'all', label: tx('Everything') }, { id: 'needed', label: tx('When I’m needed') }, { id: 'off', label: tx('Off') }]} />} />
        {level !== 'off' && (
          <SettingRow title={tx('Billing notifications')} detail={tx('When a payment fails or a trial is about to end. Emails are always sent.')}
            control={<Toggle aria-label={tx('Billing notifications')} on={settings.billingNotifications !== false} onChange={(v) => update({ billingNotifications: v })} />} />
        )}
        <button type="button" className="settings-go" onClick={onPhone}>
          <span className="font-medium">{tx('On your phone')}</span>
          <span className="ml-auto text-xs text-ink-faint">{phones === 0 ? tx('No phone paired') : phones === 1 ? tx('1 phone') : tx('{n} phones', { n: phones })}</span>
          <ChevronIcon className="settings-fold-chevron" />
        </button>
      </SettingsSection>
    </div>
  );
}
