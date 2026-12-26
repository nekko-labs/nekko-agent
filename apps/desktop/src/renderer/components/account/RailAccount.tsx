import React, { useEffect, useRef, useState } from 'react';
import type { PendingInput } from '@nekko-agent/shared';
import { tx, useTexts } from '../../texts.js';
import { useStore } from '../../store.js';
import { useT } from '../../i18n.js';
import { openSettingsGroup } from '../../settingsIndex.js';
import { runningSessionIds } from '../../liveRuns.js';
import { activeProfile, chatsOfProfile, profileStatusLine, profilesOf, switchProfile } from '../../profiles.js';
import { CheckIcon, CloudIcon, FeedbackIcon, SlidersIcon, StarIcon, UserIcon } from '../../icons.js';
import { GfGaugeIcon } from '../../gentleface-icons.js';
import { SettingsColorIcon } from '../../navIcons.js';
import { openCustomize } from '../CustomizeExperience.js';
import { openFeedback } from '../FeedbackSheet.js';
import { ProfileMark } from '../profiles/ProfileMark.js';
import { profileShortcutIndex } from '../profiles/profileDraft.js';
import { useCloudStatus } from '../cloud/useCloudStatus.js';
import { accountLine, planWord, syncGlance } from './cloudGlance.js';
import './railAccount.css';

/**
 * The rail's last row, under a divider (#5762): you, with Settings as a gear at
 * its right end once the rail is open. Your button opens a menu beside the
 * rail: switch profile, plan, sync, customization, usage and feedback. A dot
 * on your picture says sync is well, or that it needs you. The rail owns
 * `open`, because it stays wide while the menu is up.
 */
export function RailAccount({ profilesOn, open, setOpen }: { profilesOn: boolean; open: boolean; setOpen: (open: boolean) => void }) {
  useTexts();
  const t = useT();
  const settings = useStore((s) => s.settings);
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const [status] = useCloudStatus();
  const root = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const profile = activeProfile(settings);
  const signedIn = !!status?.signedIn;
  const sync = syncGlance(status);
  const line = accountLine(status);
  const name = settings?.userName?.trim() || status?.account?.email.split('@')[0] || (profilesOn ? profile.name : signedIn ? tx('You') : tx('Sign in'));

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
    const outside = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open, setOpen]);

  const pick = (run: () => void) => () => { setOpen(false); run(); };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) return;
    if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); anchor.current?.focus(); return; }
    if (e.key === 'Tab') { setOpen(false); return; }
    const target = profilesOn ? profileShortcutIndex(e.nativeEvent, e.target) : null;
    const to = target === null ? undefined : profilesOf(settings)[target];
    if (to) { e.preventDefault(); setOpen(false); void switchProfile(to.id); return; }
    const items = [...(root.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = { ArrowDown: at + 1, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: items.length - 1 }[e.key];
    if (next === undefined || !items.length) return;
    e.preventDefault();
    items[(next + items.length) % items.length].focus();
  };

  return (
    <div ref={root} className="rail-foot" onKeyDown={onKeyDown}>
      <div className="rail-divider" aria-hidden="true" />
      {open && (
        <div className="rail-menu" role="menu" aria-label={tx('Account')} id="rail-account-menu">
          {profilesOn && <ProfileRows onPick={(id) => pick(() => void switchProfile(id))()} />}
          <MenuItem Icon={UserIcon} label={tx('Profile')} note={profilesOn ? undefined : settings?.userName?.trim()} onClick={pick(() => openSettingsGroup('profile'))} />
          <MenuItem Icon={StarIcon} label={tx('Plan')} note={signedIn ? planWord(status?.account?.plan) : tx('Free')} onClick={pick(() => openSettingsGroup(signedIn ? 'plan' : 'account'))} />
          <MenuItem Icon={CloudIcon} label={tx('Sync')} note={sync.text} attention={sync.tone === 'attention'} onClick={pick(() => openSettingsGroup('cloud'))} />
          <MenuItem Icon={SlidersIcon} label={tx('Customization')} onClick={pick(openCustomize)} />
          <MenuItem Icon={GfGaugeIcon} label={tx('Usage and limits')} onClick={pick(() => openSettingsGroup('usage'))} />
          <MenuItem Icon={FeedbackIcon} label={t('nav.feedback')} testId="rail-feedback" onClick={pick(() => openFeedback('rail'))} />
        </div>
      )}
      <div className="rail-foot-row" data-current={view === 'settings' || undefined}>
        <button ref={anchor} type="button" className="rail-account" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? 'rail-account-menu' : undefined}
          aria-label={`${tx('Account')}: ${name}. ${line}`} title={`${name}. ${line}`} onClick={() => setOpen(!open)} data-testid="rail-account">
          <span className="rail-account-mark">
            <ProfileMark profile={profile} size={28} title="" />
            {signedIn && sync.tone !== 'quiet' && <span className="rail-account-dot" data-tone={sync.tone} aria-hidden="true" />}
          </span>
          <span className="rail-label rail-foot-label"><span className="truncate" dir="auto">{name}</span><small className={sync.tone === 'attention' ? 'text-warning-text' : ''}>{line}</small></span>
        </button>
        <button type="button" className="rail-gear" aria-label={t('nav.settings')} title={t('nav.settings')} aria-current={view === 'settings' ? 'page' : undefined}
          onClick={() => { setOpen(false); setView('settings'); }} data-rail-item="settings"><span className="rail-label"><SettingsColorIcon /></span></button>
      </div>
    </div>
  );
}

function MenuItem({ Icon, label, note, attention = false, testId, onClick }: {
  Icon: (p: { className?: string }) => React.JSX.Element; label: string; note?: string; attention?: boolean; testId?: string; onClick: () => void;
}) {
  return (
    <button type="button" role="menuitem" className="rail-menu-item" onClick={onClick} data-testid={testId}>
      <Icon className="h-4 w-4 shrink-0 text-ink-soft" />
      <span className="shrink-0">{label}</span>
      {note && <span className={`ml-auto min-w-0 truncate pl-2 text-xs ${attention ? 'text-warning-text' : 'text-ink-faint'}`}>{note}</span>}
    </button>
  );
}

/** Switching is one step: every profile is a row, with 1 to 9 as its key while the menu is open. */
function ProfileRows({ onPick }: { onPick: (id: string) => void }) {
  const settings = useStore((s) => s.settings);
  const sessions = useStore((s) => s.sessions);
  const profiles = profilesOf(settings);
  const active = activeProfile(settings);
  const [pending, setPending] = useState<Record<string, PendingInput>>({});
  const [running] = useState<ReadonlySet<string>>(() => new Set(runningSessionIds()));
  useEffect(() => {
    let live = true;
    window.nekko.pendingInput().then((p) => { if (live) setPending(p); }).catch(() => {}); // Status words are a hint; switching works without them.
    return () => { live = false; };
  }, []);
  if (profiles.length < 2) return null;
  return (
    <div role="group" aria-label={tx('Switch profile')} className="rail-menu-profiles">
      {profiles.map((p, i) => {
        const on = p.id === active.id;
        const status = profileStatusLine(chatsOfProfile(sessions, profiles, p), running, pending);
        return (
          <button key={p.id} type="button" role="menuitemradio" aria-checked={on} className="rail-menu-item" onClick={() => onPick(p.id)} data-profile-row={p.id}>
            <ProfileMark profile={p} size={20} title="" />
            <span className="min-w-0 truncate" dir="auto">{p.name}</span>
            <span className={`ml-auto flex shrink-0 items-center gap-2 pl-2 text-xs ${status.needsYou ? 'text-attention-text' : 'text-ink-faint'}`}>
              {status.needsYou > 0 && status.text}
              {on ? <CheckIcon className="h-3.5 w-3.5 text-accent" /> : i < 9 && <kbd className="font-mono text-2xs text-ink-faint">{i + 1}</kbd>}
            </span>
          </button>
        );
      })}
    </div>
  );
}
