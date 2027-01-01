import React from 'react';
import type { MarketplaceSkill } from '@nekko-agent/shared';
import { Modal } from './primitives/Modal.js';

const SHOWN = 12;

/** The files a skill would install beside SKILL.md: the ones it was fetched with, else its listing. */
function installedFiles(skill: MarketplaceSkill): string[] {
  if (skill.contents) return Object.keys(skill.contents).sort();
  return (skill.files ?? []).filter((f) => f !== 'SKILL.md' && !/^LICENSE/i.test(f));
}

/**
 * Asks before a skill that runs code is installed. Approving sends the install with
 * the person's approval; cancelling installs nothing.
 */
export function SkillFullAccessDialog({ skill, targetLabel, busy, onApprove, onCancel }: {
  skill: MarketplaceSkill;
  targetLabel: string;
  busy: boolean;
  onApprove: () => void;
  onCancel: () => void;
}) {
  const files = installedFiles(skill);
  return <Modal title="Runs code on your computer" onClose={onCancel} closeOnEscape={!busy} closeOnScrimClick={!busy}
    className="w-[calc(100%-32px)] max-w-md rounded-xl bg-surface p-5 shadow-(--shadow-float)">
    <div className="flex flex-col gap-4">
      <h2 className="text-base font-semibold">Runs code on your computer</h2>
      <p className="text-xs text-ink-soft">
        /{skill.name} includes scripts or other programs. Once installed to {targetLabel}, it can run them with your
        permissions, so it can act as you on this computer.
      </p>
      {files.length > 0 && (
        <div>
          <p className="mb-1 text-2xs text-ink-faint">It installs these files:</p>
          <ul className="max-h-40 overflow-auto rounded-lg border border-line px-3 py-2 font-mono text-2xs text-ink-soft">
            {files.slice(0, SHOWN).map((f) => <li key={f}>{f}</li>)}
            {files.length > SHOWN && <li className="text-ink-faint">and {files.length - SHOWN} more</li>}
          </ul>
        </div>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={onApprove}>Approve and install</button>
      </div>
    </div>
  </Modal>;
}
