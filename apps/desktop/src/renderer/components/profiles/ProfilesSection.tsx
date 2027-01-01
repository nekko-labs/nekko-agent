import React, { useState } from 'react';
import type { Profile, ProfileCopy } from '@nekko-agent/shared';
import { tx, useTexts } from '../../texts.js';
import { useStore } from '../../store.js';
import { activeProfile, chatsOfProfile, deleteProfileWords, profileChange, profilesEnabled, profilesOf, saveProfile, switchProfile, useProfilesInfo } from '../../profiles.js';
import { PlusIcon } from '../../icons.js';
import { SettingsSection } from '../SettingsSection.js';
import { StatusDot } from '../primitives/index.js';
import { ProfileCopyChoices } from './ProfileCopyChoices.js';
import { ProfileEditor } from './ProfileEditor.js';
import { ProfileMark } from './ProfileMark.js';
import { chatCountLabel, nextProfileDraft } from './profileDraft.js';

/**
 * The Profiles panel of Settings > Account (spec/platform/profiles.md): a card
 * each, then the edited one's name, icon and colour, and Delete. With Profiles
 * off in Experimental there is one profile: only its icon and colour show.
 */
export function ProfilesSection() {
  useTexts();
  const settings = useStore((s) => s.settings);
  const sessions = useStore((s) => s.sessions);
  const pushToast = useStore((s) => s.pushToast);
  const profiles = profilesOf(settings);
  const active = activeProfile(settings);
  const [selectedId, setSelectedId] = useState(active.id);
  const [draft, setDraft] = useState<{ profile: Profile; isNew: boolean; copy: ProfileCopy[] } | null>(null);
  const info = useProfilesInfo();
  const [confirming, setConfirming] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  if (!settings) return null;
  if (!profilesEnabled(settings)) return <OneProfile profile={active} />;
  const selected = profiles.find((p) => p.id === selectedId) ?? active;
  const editing = draft ?? { profile: selected, isNew: false, copy: [] as ProfileCopy[] };
  const chats = chatsOfProfile(sessions, profiles, selected);
  const dirty = draft !== null;

  const save = async () => {
    const id = await saveProfile(editing.profile, editing.isNew, { copy: editing.copy });
    if (!id) return;
    setSelectedId(id);
    setDraft(null);
    setEditorOpen(false);
  };

  const remove = async () => {
    const gone = await profileChange(() => window.nekko.profilesDelete(selected.id));
    setConfirming(false);
    if (!gone) return;
    setSelectedId(gone.activeProfileId);
    setEditorOpen(false);
    await useStore.getState().refreshSessions();
    if (gone.problem) pushToast('info', `${selected.name} is deleted. Some of its files are still in use and go when Nekko Agent next starts.`);
  };
  // The profile that still holds this computer's Nekko Cloud sign-in stays until that is per profile.
  const keeps = info?.isolated && info.legacyProfileId === selected.id;

  return (
    <SettingsSection bare id="profiles" title={tx('Profiles')} help={info?.isolated
      ? 'Personal, Work, a client: each keeps its own chats, settings, connectors and sign-ins. New chats go to the active profile.'
      : 'Personal, Work, a client: each with its own icon and colour. New chats go to the active profile. Each profile gets a folder of its own the next time Nekko Agent starts.'}>
      <ul className="profile-cards">
        {profiles.map((p) => {
          const count = chatsOfProfile(sessions, profiles, p).filter((s) => !s.parentSessionId && !s.archivedAt).length;
          return (
            <li key={p.id} className="profile-card" data-active={p.id === active.id} data-profile-card={p.id}>
              <ProfileMark profile={p} size={40} title="" />
              <span className="profile-card-name" dir="auto">{p.name}</span>
              <span>{chatCountLabel(count)}</span>
              <span className="profile-card-foot">
                {p.id === active.id
                  ? <span className="inline-flex items-center gap-1.5 text-ink-soft"><StatusDot tone="success" size={7} />{tx('In use')}</span>
                  : <button type="button" className="btn" aria-label={tx('Switch to {name}', { name: p.name })} onClick={() => void switchProfile(p.id)}>{tx('Switch')}</button>}
                <button type="button" className="btn btn-quiet" aria-label={tx('Edit {name}', { name: p.name })} aria-expanded={editorOpen && !draft?.isNew && p.id === selected.id} onClick={() => { setSelectedId(p.id); setDraft(null); setConfirming(false); setEditorOpen(!(editorOpen && !draft?.isNew && p.id === selected.id)); }}>{tx('Edit')}</button>
              </span>
            </li>
          );
        })}
        <li className="contents">
          <button type="button" className="profile-card profile-card-new" onClick={() => { setDraft({ profile: nextProfileDraft(profiles), isNew: true, copy: [] }); setEditorOpen(true); }}>
            <PlusIcon className="h-4 w-4" /> {tx('New profile')}
          </button>
        </li>
      </ul>
      {editorOpen && <div className="mt-(--q-group)">
        <div className="flex max-w-md flex-col gap-5">
          <ProfileEditor draft={editing.profile} onChange={(profile) => setDraft({ ...editing, profile })} onError={(m) => pushToast('error', m)} />
          {editing.isNew && info?.isolated && <ProfileCopyChoices from={active.name} value={editing.copy} onChange={(copy) => setDraft({ ...editing, copy })} />}
          {dirty && (
            <div className="flex gap-2">
              <button type="button" className="btn btn-primary px-3 py-1 text-xs" onClick={() => void save()}>{editing.isNew ? tx('Create profile') : tx('Save')}</button>
              <button type="button" className="btn btn-ghost px-3 py-1 text-xs" onClick={() => { setDraft(null); if (editing.isNew) setEditorOpen(false); }}>{tx('Cancel')}</button>
            </div>
          )}
          {!dirty && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-soft">
              <span>{chatCountLabel(chats.filter((s) => !s.parentSessionId).length)}</span>
              <span className="flex-1" />
              {keeps && profiles.length > 1 && <span title="It holds this computer's Nekko Cloud sign-in and connected computers for now.">{tx('Kept while it holds the Nekko Cloud sign-in')}</span>}
              {profiles.length > 1 && !confirming && !keeps && <button type="button" className="btn btn-quiet-danger" onClick={() => setConfirming(true)}>{tx('Delete profile…')}</button>}
            </div>
          )}
          {confirming && (
            <div className="flex flex-col gap-2 text-xs" role="alertdialog" aria-label={`Delete ${selected.name}?`}>
              <p>{deleteProfileWords(selected, profiles, chats.filter((s) => !s.parentSessionId).length, info?.isolated === true)}</p>
              <div className="flex gap-2">
                <button type="button" className="btn btn-confirm-danger" onClick={() => void remove()}>{tx('Delete')}</button>
                <button type="button" className="btn btn-ghost px-3 py-1 text-xs" onClick={() => setConfirming(false)}>{tx('Keep it')}</button>
              </div>
            </div>
          )}
        </div>
      </div>}
    </SettingsSection>
  );
}

/** The one profile's icon and colour, the same on every device signed in to its account. */
export function OneProfile({ profile }: { profile: Profile }) {
  const pushToast = useStore((s) => s.pushToast);
  const [draft, setDraft] = useState<Profile | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!draft) return;
    setSaving(true);
    const id = await saveProfile(draft, false);
    setSaving(false);
    if (id) setDraft(null);
  };
  return (
    <SettingsSection bare id="profiles" title={tx('Your profile')} help={tx('Your icon and colour are the same on every device where you sign in.')}>
      <div className="mt-(--q-group) flex max-w-md flex-col gap-5" data-one-profile>
        <ProfileEditor named={false} draft={draft ?? profile} onChange={setDraft} onError={(m) => pushToast('error', m)} />
        {draft && (
          <div className="flex gap-2">
            <button type="button" className="btn btn-primary px-3 py-1 text-xs" disabled={saving} onClick={() => void save()}>{tx('Save')}</button>
            <button type="button" className="btn btn-ghost px-3 py-1 text-xs" disabled={saving} onClick={() => setDraft(null)}>{tx('Cancel')}</button>
          </div>
        )}
      </div>
    </SettingsSection>
  );
}
