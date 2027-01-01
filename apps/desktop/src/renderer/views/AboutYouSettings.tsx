import React, { useState } from 'react';
import type { AppSettings, WorkProfile } from '@nekko-agent/shared';
import { tx } from '../texts.js';
import { useCloudAccountEmail } from '../components/cloud/useCloudAccountEmail.js';
import { saveEmail } from '../components/onboarding/AboutYouSteps.js';
import { PROFILES, validEmail } from '../components/onboarding/aboutYou.js';
import { saveSetupAnswers, type SetupAnswers } from '../components/onboarding/setupAnswers.js';
import { SettingRow, SettingsSection } from '../components/SettingsSection.js';

/**
 * Settings > Profile: who you are to Nekko. The name and optional email setup
 * asked for, what you mostly do, and the About you note sent with each chat.
 */
export function AboutYouSection({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => unknown }) {
  const [name, setName] = useState(settings.userName ?? '');
  const cloudEmail = useCloudAccountEmail();
  const savedEmail = settings.userEmail?.trim() ?? '';
  const defaultEmail = savedEmail || cloudEmail;
  const [emailDraft, setEmailDraft] = useState<string>();
  const email = emailDraft ?? defaultEmail;
  const [note, setNote] = useState('');
  const unsent = !!savedEmail && (settings.userEmailPending ?? '').trim().toLowerCase() === savedEmail.toLowerCase();
  /** Saves one of setup's answers here and, when signed in, with the account (a new computer brings it back). */
  const answer = async (patch: Pick<AppSettings, 'userName'> | Pick<AppSettings, 'workProfile'>, forget?: Partial<Record<keyof SetupAnswers, null>>) => {
    await update(patch);
    void saveSetupAnswers({ ...settings, ...patch }, forget);
  };
  const commitName = () => {
    const userName = name.trim();
    if (userName !== (settings.userName ?? '')) void answer({ userName }, userName ? undefined : { name: null });
  };
  const commitEmail = async () => {
    if (emailDraft === undefined) return;
    const clean = emailDraft.trim();
    // The same address again only does something while it has yet to reach Nekko Cloud.
    if ((clean === defaultEmail || clean === savedEmail) && !(unsent && clean === savedEmail)) { setEmailDraft(undefined); return; }
    if (clean && !validEmail(clean)) { setNote("That doesn't look like an email yet."); return; }
    const error = await saveEmail(clean, settings.userName);
    setEmailDraft(draft => draft === emailDraft ? undefined : draft);
    setNote(error ? `Saved here, but it didn't reach Nekko Cloud: ${error}`
      : clean ? "Saved. We'll send one email to confirm."
      // Clearing can't unsubscribe: anyone could type an address here, so only the link in its emails can.
      : savedEmail ? 'Removed here. To stop update emails, use the unsubscribe link in any of them.' : 'Saved address removed.');
  };
  const detail = note
    || (unsent && emailDraft === undefined ? "Saved here, but it hasn't reached Nekko Cloud yet. Nekko will try again." : '')
    || (!savedEmail && cloudEmail && emailDraft === undefined ? 'From Nekko Cloud. Signing in doesn’t sign you up for updates.' : 'At most one email a month about new features and important fixes. Never sold or shared; unsubscribe from any email.');
  return (
    <SettingsSection id="about-you" title={tx('About you')}>
      <SettingRow title="What Nekko calls you" htmlFor="settings-user-name" className="mt-(--q-inline)" control={
        <input id="settings-user-name" className="quiet-field max-w-[220px] py-1.5" maxLength={60} placeholder="Your name" value={name}
          onChange={(e) => setName(e.target.value)} onBlur={commitName} />
      } />
      <SettingRow title="Email for updates" htmlFor="settings-user-email" detailId="settings-user-email-note"
        detail={<span aria-live="polite">{detail}</span>}
        control={
          <input id="settings-user-email" type="email" className="quiet-field max-w-[220px] py-1.5" placeholder="Optional" value={email}
            onChange={(e) => { setEmailDraft(e.target.value); setNote(''); }} onBlur={() => void commitEmail()}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} aria-describedby="settings-user-email-note" />
        } />
      <SettingRow title="What you mostly do" htmlFor="settings-work-profile" control={
        <select id="settings-work-profile" className="quiet-field w-[220px] py-1" value={settings.workProfile ?? ''}
          onChange={(e) => void answer({ workProfile: (e.target.value || undefined) as WorkProfile | undefined }, e.target.value ? undefined : { workProfile: null })}>
          <option value="">Not chosen</option>
          {PROFILES.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
        </select>
      } />
      <label className="mt-(--q-group) block">
        <span className="block text-sm font-medium">More about you</span>
        <textarea key={settings.aboutUser ?? ''} aria-label="About you" className="quiet-field mt-(--q-inline) min-h-[100px] resize-y text-xs leading-relaxed"
          placeholder="Your role, experience, goals and how you like answers. Sent to the chosen model with every chat, so leave secrets out."
          defaultValue={settings.aboutUser ?? ''} onBlur={(e) => { if (e.target.value !== (settings.aboutUser ?? '')) void update({ aboutUser: e.target.value }); }} />
      </label>
    </SettingsSection>
  );
}
