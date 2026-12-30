import React, { useRef, useState } from 'react';
import type { Profile } from '@nekko-agent/shared';
import { PlusIcon } from '../../icons.js';
import { PROFILE_CATS, profileCat } from '../../profileCats.js';
import { squareImageDataUrl } from '../../profiles.js';
import { tx, useTexts } from '../../texts.js';
import { ChatGroupColorPicker } from '../ChatGroupColorPicker.js';
import { ProfileCatGlyph, ProfileMark, profileColor } from './ProfileMark.js';

/** The longest name a profile takes. */
export const PROFILE_NAME_MAX = 40;

/**
 * A profile's name, icon and colour: the cats, each wearing something in the
 * colour, + to upload a picture (cropped to a centred square), and the
 * chat-group colour picker. Used in Settings > Account > Profiles.
 */
export function ProfileEditor({ draft, named = true, onChange, onError }: {
  draft: Profile;
  /** Off while there is one profile: its name is shown nowhere. */
  named?: boolean;
  onChange: (next: Profile) => void;
  onError: (message: string) => void;
}) {
  useTexts();
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const color = profileColor(draft);
  const worn = draft.icon.kind === 'cat' ? profileCat(draft.icon.id) : null;
  const trait = worn && <p className="text-xs text-ink-soft" data-profile-cat={worn.id}><span className="font-medium text-ink">{worn.name}</span> {tx(worn.trait)}</p>;
  const upload = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    try {
      onChange({ ...draft, icon: { kind: 'image', dataUrl: await squareImageDataUrl(f) } });
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
      if (file.current) file.current.value = '';
    }
  };
  return (
    <div className="flex flex-col gap-5" data-profile-editor>
      <div className="flex items-center gap-4">
        <ProfileMark profile={draft} size={72} />
        {!named && trait}
        {named && <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-2xs text-ink-faint">Name</span>
          <input
            className="quiet-field text-sm"
            value={draft.name}
            maxLength={PROFILE_NAME_MAX}
            placeholder="Work"
            aria-label="Profile name"
            onChange={(e) => onChange({ ...draft, name: e.target.value })}
          />
        </label>}
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-2xs text-ink-faint" id="profile-icon-label">Icon</span>
        <div role="radiogroup" aria-labelledby="profile-icon-label" className="grid grid-cols-[repeat(auto-fill,52px)] gap-2">
          {PROFILE_CATS.map((cat) => {
            const on = worn?.id === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={`${cat.name}. ${tx(cat.trait)}`}
                title={`${cat.name}. ${tx(cat.trait)}`}
                className="profile-icon-choice"
                style={{ color, outlineColor: on ? color : undefined }}
                data-on={on || undefined}
                onClick={() => onChange({ ...draft, icon: { kind: 'cat', id: cat.id } })}
              >
                <ProfileCatGlyph cat={cat} size={44} />
              </button>
            );
          })}
          {draft.icon.kind === 'image' && (
            <button type="button" role="radio" aria-checked className="profile-icon-choice" data-on style={{ outlineColor: color }} aria-label="Your picture" title="Your picture">
              <ProfileMark profile={draft} size={44} />
            </button>
          )}
          <button
            type="button"
            className="profile-icon-choice profile-icon-upload"
            aria-label="Upload a picture"
            title="Upload a picture: it is cropped to a square"
            disabled={busy}
            onClick={() => file.current?.click()}
          >
            <PlusIcon className="h-3.5 w-3.5" />
          </button>
          <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(e) => void upload(e.target.files?.[0])} data-profile-upload />
        </div>
        {named && trait}
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-2xs text-ink-faint">Colour</span>
        <ChatGroupColorPicker value={draft.color} onChange={(c) => onChange({ ...draft, color: c })} />
      </div>
    </div>
  );
}
