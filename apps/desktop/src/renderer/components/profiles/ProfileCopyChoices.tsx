import React from 'react';
import type { ProfileCopy } from '@nekko-agent/shared';
import { Toggle } from '../primitives/Toggle.js';

/** What a new profile may copy, once, from the active one (spec/platform/profiles.md, "New profile"). */
export const PROFILE_COPIES: ReadonlyArray<{ key: ProfileCopy; label: string }> = [
  { key: 'look', label: 'Look and layout' },
  { key: 'permissions', label: 'Permission rules' },
  { key: 'skills', label: 'Skills and prompts' },
];

/**
 * The new-profile editor's copies: off by default, so a profile starts empty.
 * Chats, notes, folders, connectors and sign-ins are never offered.
 */
export function ProfileCopyChoices({ from, value, onChange }: {
  from: string;
  value: readonly ProfileCopy[];
  onChange: (next: ProfileCopy[]) => void;
}) {
  return (
    <div className="flex flex-col gap-2" data-profile-copies>
      <span className="text-2xs text-ink-faint">It starts empty. Copy from {from}, once:</span>
      {PROFILE_COPIES.map(({ key, label }) => (
        <div key={key} className="flex items-center justify-between gap-3 text-sm">
          <span>{label}</span>
          <Toggle
            value={value.includes(key)}
            label={`Copy ${label.toLowerCase()} from ${from}`}
            onChange={(on) => onChange(on ? [...value, key] : value.filter((k) => k !== key))}
          />
        </div>
      ))}
      <span className="text-2xs text-ink-faint">Chats, notes, folders, connectors and sign-ins stay in {from}.</span>
    </div>
  );
}
