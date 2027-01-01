import React, { useMemo } from 'react';
import type { AppSettings } from '@nekko-agent/shared';
import { CheckIcon, ChevronDownIcon, ChatIcon, CloseIcon, PlusIcon, SendIcon } from '../../icons.js';
import { useT } from '../../i18n.js';
import { navOrder, railItemVisible } from '../../nav-order.js';
import { RAIL_KEYS, railItem, type RailKey } from '../../railItems.js';
import { useStore, viewEnabled, type View } from '../../store.js';
import { msg, tx, useTexts } from '../../texts.js';
import { NekkoAvatar } from '../Mascot.js';
import { ProfileMark } from '../profiles/ProfileMark.js';
import { activeProfile } from '../../profiles.js';
import './look.css';

/** Chats to fill the list with. */
const CHATS = [
  msg('Fix the sign-in redirect'), msg('Tidy the settings page'), msg('Speed up image uploads'), msg('Compare two hosting plans'),
  msg('Plan the team offsite'), msg('Find the slow query'), msg('Write the release notes'), msg('Sort the bug reports'),
  msg('Review the contract'), msg('Draft the spring newsletter'), msg('Check last month’s costs'), msg('Name the new feature'),
  msg('Update the API docs'), msg('Book the train to Kyoto'), msg('Clean up old branches'), msg('Explain the error log'),
];

export interface Look { density: 'comfortable' | 'compact'; view: 'board' | 'tabs'; box: 'card' | 'panel'; scale: number }

function Window({ title, main = false, mascot, children }: { title: string; main?: boolean; mascot: boolean; children: React.ReactNode }) {
  return (
    <div className="lp-window" data-main={main || undefined}>
      <div className="lp-head"><NekkoAvatar size={16} stationary /><b>{title}</b><CloseIcon /></div>
      <div className="lp-talk">{children}</div>
      <div className="lp-box">
        {mascot && <span className="lp-cat"><NekkoAvatar size={40} stationary /></span>}
        <div className="lp-box-head">{tx('Message')}</div>
        <div className="lp-box-words">{tx('Message Nekko Agent…')}</div>
        <div className="lp-box-foot"><PlusIcon /><span className="lp-box-model">Opus 5.5</span><SendIcon /></div>
      </div>
    </div>
  );
}

/**
 * The app, drawn small from its own colours, icons and fonts, showing the
 * choices on Look and layout. Every size is in `em` of the stage, so text size
 * is one number. What changes moves the way the app's own part would (look.css).
 */
export function LookPreview({ settings, look }: { settings: AppSettings; look: Look }) {
  useTexts();
  const t = useT();
  useStore((s) => s.hasFleet);
  const rail = useMemo(() => navOrder(RAIL_KEYS, settings.navOrder).filter((k: RailKey) => k === 'command' || (k !== 'settings' && viewEnabled(k as View, settings) && railItemVisible(k, settings.sidebarViews))), [settings]);
  const mascot = settings.mascotEnabled === true;
  return (
    <div className="lp" role="img" aria-label={tx('The Agents page with these choices')} data-look-preview data-density={look.density} data-view={look.view} data-box={look.view === 'tabs' ? look.box : 'card'}>
      <div className="lp-stage" style={{ '--lp-scale': look.scale / 100 } as React.CSSProperties} aria-hidden="true">
        <div className="lp-rail">
          {rail.map((k) => { const { Icon } = railItem(k); return <span key={k} data-on={k === 'command' || undefined} title={t(railItem(k).labelKey)}><Icon /></span>; })}
          <span><ProfileMark profile={activeProfile(settings)} size={20} /></span>
        </div>
        <div className="lp-list">
          <div className="lp-group"><ChevronDownIcon />{tx('Done')}</div>
          {CHATS.map((c, i) => (
            <div key={c} className="lp-chat" data-on={i === 0 || undefined}>
              <div><CheckIcon /><ChatIcon /><span>{tx(c)}</span><time>{i * 3 + 1}m</time></div>
              <div className="lp-model"><div>Opus 5.5</div></div>
            </div>
          ))}
        </div>
        <div className="lp-wall">
          <div className="lp-tabs"><div>{CHATS.slice(0, 3).map((c, i) => <span key={c} data-on={i === 0 || undefined}>{tx(c)}</span>)}</div></div>
          <div className="lp-windows">
            <Window title={tx(CHATS[0])} main mascot={mascot}>
              <p className="lp-ask">{tx('After signing in, people land on the home page. Send them back to the page they were on.')}</p>
              <p className="lp-steps">{tx('Read 2 files, edited 2, ran the tests')}</p>
              <p>{tx('Fixed. Sign-in now remembers the page you started on and returns you there, or to the home page when there is none.')}</p>
            </Window>
            <div className="lp-side">
              <div>
                <Window title={tx(CHATS[1])} mascot={mascot}><p className="lp-steps">{tx('Working')}</p></Window>
                <Window title={tx(CHATS[2])} mascot={mascot}><p className="lp-steps">{tx('Done')}</p></Window>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
