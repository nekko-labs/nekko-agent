import { msg } from './texts.js';
import cats from './profileCats.json';

/**
 * The cats a profile can wear (spec/platform/profiles.md): our own art, on
 * Nekko's 32px grid. Drawn in scripts/build-profile-cats.mjs, which writes the
 * same file for the iPhone and Android, so a profile looks the same everywhere.
 * Ids are saved with profiles and in Nekko Cloud: never rename or remove one.
 */
export interface ProfileCat {
  id: string;
  name: string;
  /** Who this cat is, in a few words. */
  trait: string;
  /** The ids of the icons this cat took over from. */
  was: string[];
  /** `line` follows the theme, `tint` is the profile's colour, anything else is the coat. */
  layers: Array<{ color: string; rects: number[][] }>;
}

export const PROFILE_CATS: readonly ProfileCat[] = cats;

/** The traits, listed so they are translated. */
export const PROFILE_CAT_TRAITS = [
  msg('Calm. Naps between meetings.'),
  msg('Sunny. Says yes first, plans second.'),
  msg('Quiet. Notices everything.'),
  msg('Bookish. Reads the whole manual.'),
  msg('Kind. Remembers your birthday.'),
  msg('Focused. Headphones on, world off.'),
  msg('Proud. Will tell you when you are wrong.'),
  msg('Bold. Always takes the risky branch.'),
  msg('Cosy. Bald, and always cold.'),
  msg('Gentle. One blue eye, one gold.'),
  msg('Fierce. Finishes what it starts.'),
  msg('Dreamy. Best ideas after midnight.'),
];

/** The cat for a saved id, an older icon's id included; the first cat for one this version doesn't know. */
export function profileCat(id: string): ProfileCat {
  return PROFILE_CATS.find((c) => c.id === id || c.was.includes(id)) ?? PROFILE_CATS[0];
}
