import React, { useState } from 'react';
import type { Profile, ProfileCopy } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { activeProfile, chatsOfProfile, deleteProfileWords, profileChange, profilesEnabled, profilesOf, saveProfile, switchProfile, useProfilesInfo } from '../../profiles.js';
import { PlusIcon } from '../../icons.js';
import { SettingsSection } from '../SettingsSection.js';
import { ProfileCopyChoices } from './ProfileCopyChoices.js';
import { ProfileEditor } from './ProfileEditor.js';
import { ProfileMark } from './ProfileMark.js';
import { chatCountLabel, nextProfileDraft } from './ProfileSwitcher.js';

/**
 * Settings > Profiles (spec/platform/profiles.md): the list, then the selected
 * profile's name, icon and colour, and Delete. Shown once Profiles is on in
 * Experimental.
 */
export function ProfilesSection() {
  const settings = useStore((s) => s.settings);
  const sessions = useStore((s) => s.sessions);
  const pushToast = useStore((s) => s.pushToast);
  const profiles = profilesOf(settings);
  const active = activeProfile(settings);
  const [selectedId, setSelectedId] = useState(active.id);
  const [draft, setDraft] = useState<{ profile: Profile; isNew: boolean; copy: ProfileCopy[] } | null>(null);
  const info = useProfilesInfo();
  const [confirming, setConfirming] = useState(false);
  if (!profilesEnabled(settings)) return null;
  const selected = profiles.find((p) => p.id === selectedId) ?? active;
  const editing = draft ?? { profile: selected, isNew: false, copy: [] as ProfileCopy[] };
  const chats = chatsOfProfile(sessions, profiles, selected);
  const dirty = draft !== null;

  const save = async () => {
    const id = await saveProfile(editing.profile, editing.isNew, { copy: editing.copy });
    if (!id) return;
    setSelectedId(id);
    setDraft(null);
  };

  const remove = async () => {
    const gone = await profileChange(() => window.nekko.profilesDelete(selected.id));
    setConfirming(false);
    if (!gone) return;
    setSelectedId(gone.activeProfileId);
    await useStore.getState().refreshSessions();
    if (gone.problem) pushToast('info', `${selected.name} is deleted. Some of its files are still in use and go when Nekko Agent next starts.`);
  };
  // The profile that still holds this computer's Nekko Cloud sign-in stays until that is per profile.
  const keeps = info?.isolated && info.legacyProfileId === selected.id;

  return (
    <SettingsSection id="profiles" title="Profiles" help={info?.isolated
      ? 'Personal, Work, a client: each keeps its own chats, settings, connectors and sign-ins. New chats go to the active profile.'
      : 'Personal, Work, a client: each with its own icon and colour. New chats go to the active profile. Each profile gets a folder of its own the next time Nekko Agent starts.'}>
      <div className="mt-(--q-inline) flex flex-wrap gap-6">
        <div className="flex w-48 flex-col gap-1" role="listbox" aria-label="Profiles">
          {profiles.map((p) => (
            <button
              key={p.id}
              type="button"
              role="option"
              aria-selected={!draft?.isNew && p.id === selected.id}
              className={`quiet-row flex items-center gap-3 rounded-lg px-3 py-2 text-start text-sm ${!draft?.isNew && p.id === selected.id ? 'bg-(--accent-soft)' : ''}`}
              onClick={() => { setSelectedId(p.id); setDraft(null); setConfirming(false); }}
            >
              <ProfileMark profile={p} size={24} title="" />
              <span className="min-w-0 flex-1 truncate" dir="auto">{p.name}</span>
              {p.id === active.id && <span className="text-2xs text-ink-faint">Active</span>}
            </button>
          ))}
          <button type="button" className="quiet-row flex items-center gap-3 rounded-lg px-3 py-2 text-sm text-ink-soft" onClick={() => setDraft({ profile: nextProfileDraft(profiles), isNew: true, copy: [] })}>
            <PlusIcon className="h-3.5 w-3.5" /> New profile
          </button>
        </div>
        <div className="flex min-w-[280px] max-w-md flex-1 flex-col gap-5">
          <ProfileEditor draft={editing.profile} onChange={(profile) => setDraft({ ...editing, profile })} onError={(m) => pushToast('error', m)} />
          {editing.isNew && info?.isolated && <ProfileCopyChoices from={active.name} value={editing.copy} onChange={(copy) => setDraft({ ...editing, copy })} />}
          {dirty && (
            <div className="flex gap-2">
              <button type="button" className="btn btn-primary px-3 py-1 text-xs" onClick={() => void save()}>{editing.isNew ? 'Create profile' : 'Save'}</button>
              <button type="button" className="btn btn-ghost px-3 py-1 text-xs" onClick={() => setDraft(null)}>Cancel</button>
            </div>
          )}
          {!dirty && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-soft">
              <span>{chatCountLabel(chats.filter((s) => !s.parentSessionId).length)}</span>
              <span className="flex-1" />
              {selected.id !== active.id && <button type="button" className="btn btn-ghost px-3 py-1 text-xs" onClick={() => void switchProfile(selected.id)}>Make active</button>}
              {keeps && profiles.length > 1 && <span title="It holds this computer's Nekko Cloud sign-in and connected computers for now.">Kept while it holds the Nekko Cloud sign-in</span>}
              {profiles.length > 1 && !confirming && !keeps && <button type="button" className="btn btn-ghost px-3 py-1 text-xs text-(--danger-text)" onClick={() => setConfirming(true)}>Delete profile…</button>}
            </div>
          )}
          {confirming && (
            <div className="flex flex-col gap-2 text-xs" role="alertdialog" aria-label={`Delete ${selected.name}?`}>
              <p>{deleteProfileWords(selected, profiles, chats.filter((s) => !s.parentSessionId).length, info?.isolated === true)}</p>
              <div className="flex gap-2">
                <button type="button" className="btn btn-ghost px-3 py-1 text-xs text-(--danger-text)" onClick={() => void remove()}>Delete</button>
                <button type="button" className="btn btn-ghost px-3 py-1 text-xs" onClick={() => setConfirming(false)}>Keep it</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </SettingsSection>
  );
}
