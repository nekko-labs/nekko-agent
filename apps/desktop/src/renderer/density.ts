import type { AppSettings } from '@nekko-agent/shared';
import { resolveThemeAppearance } from './themeMode.js';

/** What is drawn now: the person's own density, else the theme's. */
export function densityOf(settings: AppSettings): 'comfortable' | 'compact' {
  const dark = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  return settings.density ?? (resolveThemeAppearance(settings, dark).preset?.density === 'compact' ? 'compact' : 'comfortable');
}
