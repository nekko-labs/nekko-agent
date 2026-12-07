import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PendingInput, Profile } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { saveSettings } from '../../settingsIndex.js';
import { openSettingsPage } from '../../settingsPage.js';
import { runningSessionIds } from '../../liveRuns.js';
import { PROFILE_CATS } from '../../profileCats.js';
import { activeProfile, addProfilePatch, chatsOfProfile, newProfileId, profileStatusLine, profilesOf, updateProfilePatch } from '../../profiles.js';
import { CheckIcon, PlusIcon } from '../../icons.js';
import { ProfileEditor } from './ProfileEditor.js';
import { ProfileMark } from './ProfileMark.js';

/**
 * In the open window, 1..9 switches to that row's profile. Not a global chord:
 * Ctrl+1..9 selects a wall window and Ctrl/Cmd+Shift+1..2 picks the wall layout.
 */
export function profileShortcutIndex(e: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'key'>, target?: EventTarget | null): number | null {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  if (typeof HTMLElement !== 'undefined' && target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return null;
  return /^[1-9]$/.test(e.key) ? Number(e.key) - 1 : null;
}

export function switchProfile(id: string) {
  if (useStore.getState().settings?.activeProfileId !== id) void saveSettings({ activeProfileId: id });
}

/** A new profile's starting look: the next cat and colour along, so two never start alike. */
export function nextProfileDraft(existing: readonly Profile[]): Profile {
  const n = existing.length;
  return { id: newProfileId(), name: '', color: n % 8, icon: { kind: 'cat', id: PROFILE_CATS[(n * 5) % PROFILE_CATS.length].id }, createdAt: Date.now() };
}

type Pane = { kind: 'list' } | { kind: 'edit'; draft: Profile; isNew: boolean };

/**
 * The rail's profile control, right above Send feedback (spec/platform/profiles.md):
 * the active profile's mark, and a window beside the rail for switching,
 * making and editing profiles.
 */
export function ProfileSwitcher({ label }: { label: (name: string) => string }) {
  const settings = useStore((s) => s.settings);
  const sessions = useStore((s) => s.sessions);
  const pushToast = useStore((s) => s.pushToast);
  const profiles = profilesOf(settings);
  const active = activeProfile(settings);
  const [open, setOpen] = useState(false);
  const [pane, setPane] = useState<Pane>({ kind: 'list' });
  const paneRef = useRef<Pane['kind']>('list');
  paneRef.current = pane.kind;
  const [pending, setPending] = useState<Record<string, PendingInput>>({});
  const [running, setRunning] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<React.CSSProperties>({});

  // Beside the rail, its foot level with the button (a menu above it would cover
  // the rail), lifted when it is taller than the room above: the editor is.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const height = pop.current?.offsetHeight ?? 0;
      const top = Math.max(8, Math.min(r.bottom - height, window.innerHeight - 8 - height));
      setStyle({ left: r.right + 8, top, width: Math.min(360, window.innerWidth - r.right - 16), maxHeight: window.innerHeight - 16 });
    };
    place();
    // Its height changes with the pane, a picture loading or the colour wheel opening.
    const size = new ResizeObserver(place);
    if (pop.current) size.observe(pop.current);
    window.addEventListener('resize', place);
    return () => { size.disconnect(); window.removeEventListener('resize', place); };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setRunning(new Set(runningSessionIds()));
    window.nekko.pendingInput().then(setPending).catch(() => {}); // Status words are a hint; the window works without them.
    const onDoc = (e: MouseEvent) => { const t = e.target as Node; if (!anchor.current?.contains(t) && !pop.current?.contains(t)) close(); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { close(); anchor.current?.focus(); return; }
      const i = paneRef.current === 'list' ? profileShortcutIndex(e, e.target) : null;
      const target = i === null ? undefined : profilesOf(useStore.getState().settings)[i];
      if (!target) return;
      e.preventDefault();
      switchProfile(target.id);
      close();
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const close = () => { setOpen(false); setPane({ kind: 'list' }); };

  const save = async (draft: Profile, isNew: boolean) => {
    const name = draft.name.trim();
    if (!name) { pushToast('error', 'Give the profile a name.'); return; }
    const profile = { ...draft, name };
    const current = useStore.getState().settings;
    await saveSettings(isNew ? { ...addProfilePatch(current, profile), activeProfileId: profile.id } : updateProfilePatch(current, profile.id, profile));
    setPane({ kind: 'list' });
  };

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="nav-item rail-profile"
        aria-label={label(active.name)}
        title={label(active.name)}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
        data-testid="rail-profile"
      >
        <span className="grid h-10 w-10 shrink-0 place-items-center"><ProfileMark profile={active} size={28} title="" /></span>
        <span className="rail-label truncate text-sm font-medium" dir="auto">{active.name}</span>
      </button>
      {open && createPortal(
        <div ref={pop} role="dialog" aria-label="Profiles" className="card fixed z-[1000] flex flex-col overflow-y-auto p-2 shadow-(--shadow-float) profile-switcher" style={style} data-profile-switcher>
          {pane.kind === 'list' ? (
            <>
              <div className="flex items-center gap-3 p-3">
                <ProfileMark profile={active} size={48} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-base font-semibold" dir="auto">{active.name}</div>
                  <div className="text-2xs text-ink-faint">{chatCountLabel(chatsOfProfile(sessions, profiles, active).filter((s) => !s.parentSessionId && !s.archivedAt).length)}</div>
                </div>
                <button type="button" className="btn btn-ghost px-2 py-1 text-xs" onClick={() => setPane({ kind: 'edit', draft: active, isNew: false })}>Edit</button>
              </div>
              {profiles.length > 1 && <div className="quiet-group-label-dense px-3 pt-2">Switch to</div>}
              {profiles.length > 1 && profiles.map((p, i) => {
                const status = profileStatusLine(chatsOfProfile(sessions, profiles, p), running, pending);
                const on = p.id === active.id;
                return (
                  <button key={p.id} type="button" className="quiet-row flex items-center gap-3 rounded-lg px-3 py-2 text-start" aria-current={on || undefined} onClick={() => { switchProfile(p.id); close(); }} data-profile-row={p.id}>
                    <ProfileMark profile={p} size={28} title="" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm" dir="auto">{p.name}</span>
                      <span className="block text-2xs" style={{ color: status.needsYou ? 'var(--attention-text)' : 'var(--ink-faint)' }}>{status.text}</span>
                    </span>
                    {on ? <CheckIcon className="h-3.5 w-3.5 text-accent" /> : i < 9 && <kbd className="font-mono text-2xs text-ink-faint" title={`Press ${i + 1} to switch`}>{i + 1}</kbd>}
                  </button>
                );
              })}
              <div className="quiet-rule my-2" />
              <button type="button" className="quiet-row flex items-center gap-3 rounded-lg px-3 py-2 text-sm text-ink-soft" onClick={() => setPane({ kind: 'edit', draft: nextProfileDraft(profiles), isNew: true })}>
                <PlusIcon className="h-3.5 w-3.5" /> New profile
              </button>
              <button type="button" className="quiet-row rounded-lg px-3 py-2 text-start text-sm text-ink-soft" onClick={() => { close(); openSettingsPage('profile'); }}>Manage profiles…</button>
            </>
          ) : (
            <div className="flex flex-col gap-5 p-3">
              <div className="text-sm font-semibold">{pane.isNew ? 'New profile' : 'Edit profile'}</div>
              <ProfileEditor draft={pane.draft} onChange={(draft) => setPane({ ...pane, draft })} onError={(m) => pushToast('error', m)} />
              {pane.isNew && <p className="text-2xs text-ink-faint">It starts empty. Models in one profile can still reach another profile's folders until profiles are isolated.</p>}
              <div className="flex justify-end gap-2">
                <button type="button" className="btn btn-ghost px-3 py-1 text-xs" onClick={() => setPane({ kind: 'list' })}>Cancel</button>
                <button type="button" className="btn btn-primary px-3 py-1 text-xs" onClick={() => void save(pane.draft, pane.isNew)}>{pane.isNew ? 'Create profile' : 'Save'}</button>
              </div>
            </div>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}

export function chatCountLabel(n: number): string {
  return n === 1 ? '1 chat' : `${n} chats`;
}
