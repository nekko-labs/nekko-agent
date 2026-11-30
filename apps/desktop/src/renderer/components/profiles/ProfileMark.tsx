import React from 'react';
import type { Profile } from '@nekko-agent/shared';
import { PROFILE_CATS, type ProfileCat } from '../../profileCats.js';
import { chatGroupColorValue } from '../../views/chatGroups.js';

/** Only a picture the app itself made is drawn: settings can be edited or restored from a file. */
const SAFE_IMAGE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

export function profileColor(profile: Pick<Profile, 'color'>): string {
  return chatGroupColorValue(profile.color);
}

/** One built-in cat, drawn in `currentColor`. The markup is our bundled constant, never user input. */
export function ProfileCatGlyph({ cat, size }: { cat: ProfileCat; size: number }) {
  return <svg aria-hidden="true" viewBox={cat.viewBox} width={size} height={size} dangerouslySetInnerHTML={{ __html: cat.body }} />;
}

/**
 * A profile's mark: its cat in its colour on a soft tint of that colour, or the
 * picture the user uploaded. `bare` drops the tile, for a window title.
 */
export function ProfileMark({ profile, size = 32, bare = false, title }: { profile: Profile; size?: number; bare?: boolean; title?: string }) {
  const color = profileColor(profile);
  const label = title ?? `${profile.name} profile`;
  if (profile.icon.kind === 'image' && SAFE_IMAGE.test(profile.icon.dataUrl)) {
    return <img src={profile.icon.dataUrl} alt={label} title={title} width={size} height={size} className="shrink-0 object-cover" style={{ borderRadius: '30%' }} data-profile-mark={profile.id} />;
  }
  const iconId = profile.icon.kind === 'cat' ? profile.icon.id : '';
  const cat = PROFILE_CATS.find((c) => c.id === iconId) ?? PROFILE_CATS[0];
  const glyph = <ProfileCatGlyph cat={cat} size={bare ? size : Math.round(size * 0.62)} />;
  return (
    <span
      role="img"
      aria-label={label}
      title={title}
      className="inline-grid shrink-0 place-items-center"
      style={{ width: size, height: size, color, borderRadius: '30%', background: bare ? undefined : `color-mix(in srgb, ${color} 18%, transparent)` }}
      data-profile-mark={profile.id}
    >
      {glyph}
    </span>
  );
}
