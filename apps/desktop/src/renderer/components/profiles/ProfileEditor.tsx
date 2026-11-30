import React, { useRef, useState } from 'react';
import type { Profile } from '@nekko-agent/shared';
import { PlusIcon } from '../../icons.js';
import { PROFILE_CATS } from '../../profileCats.js';
import { squareImageDataUrl } from '../../profiles.js';
import { ChatGroupColorPicker } from '../ChatGroupColorPicker.js';
import { ProfileCatGlyph, ProfileMark, profileColor } from './ProfileMark.js';

/** The longest name a profile takes. */
export const PROFILE_NAME_MAX = 40;

/**
 * A profile's name, icon and colour: the cats tinted with the colour, + to
 * upload a picture (cropped to a centred square), and the chat-group colour
 * picker. Used in the switcher window and Settings > Profiles.
 */
export function ProfileEditor({ draft, onChange, onError }: {
  draft: Profile;
  onChange: (next: Profile) => void;
  onError: (message: string) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const color = profileColor(draft);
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
        <ProfileMark profile={draft} size={56} />
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-2xs text-ink-faint">Name</span>
          <input
            className="quiet-field text-sm"
            value={draft.name}
            maxLength={PROFILE_NAME_MAX}
            placeholder="Work"
            aria-label="Profile name"
            onChange={(e) => onChange({ ...draft, name: e.target.value })}
          />
        </label>
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-2xs text-ink-faint" id="profile-icon-label">Icon</span>
        <div role="radiogroup" aria-labelledby="profile-icon-label" className="grid grid-cols-[repeat(auto-fill,36px)] gap-2">
          {PROFILE_CATS.map((cat, i) => {
            const on = draft.icon.kind === 'cat' && draft.icon.id === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={`Cat ${i + 1}`}
                title={`Cat ${i + 1} (${cat.set})`}
                className="profile-icon-choice"
                style={{ color, outlineColor: on ? color : undefined }}
                data-on={on || undefined}
                onClick={() => onChange({ ...draft, icon: { kind: 'cat', id: cat.id } })}
              >
                <ProfileCatGlyph cat={cat} size={22} />
              </button>
            );
          })}
          {draft.icon.kind === 'image' && (
            <button type="button" role="radio" aria-checked className="profile-icon-choice" data-on style={{ outlineColor: color }} aria-label="Your picture" title="Your picture">
              <ProfileMark profile={draft} size={32} />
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
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-2xs text-ink-faint">Colour</span>
        <ChatGroupColorPicker value={draft.color} onChange={(c) => onChange({ ...draft, color: c })} />
      </div>
    </div>
  );
}
