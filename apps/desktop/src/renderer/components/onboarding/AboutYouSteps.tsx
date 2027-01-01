import React from 'react';
import type { AppSettings } from '@nekko-agent/shared';
import { useStore } from '../../store.js';

async function save(patch: Partial<AppSettings>) {
  const next = await window.nekko.updateSettings(patch);
  useStore.setState({ settings: next });
  return next;
}

/** The engine's error without Electron's "Error invoking remote method" wrapper. */
const message = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/**
 * Saves the email and joins Nekko Cloud's update list once per new address,
 * or again for one that hasn't reached it yet. The address stays saved here
 * even when Nekko Cloud can't be reached: the engine keeps it pending and
 * sends it later, and the returned message says so. Clearing the email only
 * forgets it here; the update emails each carry an unsubscribe link.
 */
export async function saveEmail(email: string, name?: string): Promise<string | null> {
  const clean = email.trim();
  const before = useStore.getState().settings?.userEmail ?? '';
  const next = await save(clean ? { userEmail: clean } : { userEmail: '', userEmailPending: null });
  if (!clean) return null;
  const unsent = (next.userEmailPending ?? '').trim().toLowerCase() === clean.toLowerCase();
  if (clean.toLowerCase() === before.toLowerCase() && !unsent) return null;
  try {
    await window.nekko.updatesJoin(clean, name?.trim() || undefined);
    return null;
  } catch (e) {
    return message(e);
  } finally {
    // The engine recorded whether the address is still to be sent.
    const fresh = await window.nekko.getSettings?.().catch(() => null);
    if (fresh) useStore.setState({ settings: fresh });
  }
}

/** The size of the mascot on every setup page after Hello (Hello's own is larger). One value, so the pages agree. */
export const SETUP_NEKKO_SIZE = 64;

/** The newest pixel Nekko (the peeking cat's face), whole. In dark themes he takes his fixed colours
 * (--nekko-*, spec/brand/colour-palette.md) and his mouth; in light themes he follows the theme's ink. */
export function SetupNekko({ size = 72, happy = false, className = '' }: { size?: number; happy?: boolean; className?: string }) {
  return (
    <svg className={`setup-nekko ${className}`} viewBox="0 0 32 28" width={size} height={size * 0.875} shapeRendering="crispEdges" aria-hidden="true" focusable="false">
      <path d="M4 5H6V7H8V9H11V10H21V9H24V7H26V5H28V19H27V22H25V24H22V26H10V24H7V22H5V19H4Z" fill="var(--nekko-face, var(--surface))" stroke="var(--nekko-line, var(--ink))" strokeWidth="2" />
      <g fill="var(--nekko-eyes, var(--ink))">
        {happy
          ? <path d="M10 17V15H11V14H13V15H14V17H13V16H11V17Z M19 17V15H20V14H22V15H23V17H22V16H20V17Z" />
          : <path className="setup-nekko-eyes" d="M11 15H13V18H11Z M20 15H22V18H20Z" />}
      </g>
      <path d="M15 20H17V21H15Z" fill="var(--nekko-mouth, transparent)" />
    </svg>
  );
}
