import React from 'react';
import type { Profile } from '@nekko-agent/shared';
import { profileCat, type ProfileCat } from '../../profileCats.js';
import { chatGroupColorValue } from '../../views/chatGroups.js';

/** Only a picture the app itself made is drawn: settings can be edited or restored from a file. */
const SAFE_IMAGE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

export function profileColor(profile: Pick<Profile, 'color'>): string {
  return chatGroupColorValue(profile.color);
}

const FILL: Record<string, string> = { line: 'var(--cat-line)', tint: 'currentColor' };

/** One cat on nothing: its own coat, with what it wears in `currentColor`. */
export function ProfileCatGlyph({ cat, size }: { cat: ProfileCat; size: number }) {
  return (
    <svg aria-hidden="true" viewBox="1 1 30 30" width={size} height={size} shapeRendering="crispEdges">
      {cat.layers.map((l) => <path key={l.color} fill={FILL[l.color] ?? l.color} d={l.rects.map(([x, y, w, h]) => `M${x} ${y}h${w}v${h}h-${w}z`).join('')} />)}
    </svg>
  );
}

/** A profile's mark: its cat, wearing something in the profile's colour, or the picture the user uploaded. */
export function ProfileMark({ profile, size = 32, title }: { profile: Profile; size?: number; title?: string }) {
  const label = title ?? `${profile.name} profile`;
  if (profile.icon.kind === 'image' && SAFE_IMAGE.test(profile.icon.dataUrl)) {
    return <img src={profile.icon.dataUrl} alt={label} title={title} width={size} height={size} className="shrink-0 object-cover" style={{ borderRadius: '30%' }} data-profile-mark={profile.id} />;
  }
  return (
    <span role="img" aria-label={label} title={title} className="inline-grid shrink-0 place-items-center" style={{ width: size, height: size, color: profileColor(profile) }} data-profile-mark={profile.id}>
      <ProfileCatGlyph cat={profileCat(profile.icon.kind === 'cat' ? profile.icon.id : '')} size={size} />
    </span>
  );
}
