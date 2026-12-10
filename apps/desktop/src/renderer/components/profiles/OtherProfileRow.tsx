import React, { useContext, useState } from 'react';
import type { Profile, ToolResult } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { WatchSessionContext } from '../../agentWatches.js';
import { continueInProfile, refusedAction } from '../../profiles.js';
import { ProfileMark } from './ProfileMark.js';

/**
 * A tool call refused because it reached another profile's folder
 * (spec/platform/profiles.md, "When a model reaches across"): the row says
 * whose folder it is, which the model is never told, and offers Continue in
 * that profile. There is nothing to approve: a profile's folders stay its own.
 */
export function OtherProfileRow({ result }: { result: ToolResult }) {
  const sessionId = useContext(WatchSessionContext);
  const other = result.otherProfile;
  const profile = useStore((s) => (other ? s.settings?.profiles?.find((p) => p.id === other.profileId) : undefined));
  const [busy, setBusy] = useState(false);
  const onContinue = profile && sessionId
    ? () => { setBusy(true); void continueInProfile(sessionId, profile.id).finally(() => setBusy(false)); }
    : undefined;
  return <OtherProfileRowView result={result} profile={profile} onContinue={onContinue} busy={busy} />;
}

/** The row itself, from the profile it names (undefined: one deleted since). */
export function OtherProfileRowView({ result, profile, onContinue, busy = false }: { result: ToolResult; profile?: Profile; onContinue?: () => void; busy?: boolean }) {
  const other = result.otherProfile;
  if (!other) return null;
  const tried = refusedAction(result.output);
  const path = tried?.path ?? other.root;
  const verb = tried?.verb ?? 'use';
  return (
    <div className="my-1 flex flex-wrap items-center gap-x-3 gap-y-1 py-1 font-sans text-xs text-ink-soft" role="note" data-other-profile-row={other.profileId}>
      {profile && <ProfileMark profile={profile} size={18} title="" />}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        Could not {verb} <code className="font-mono text-ink">{path}</code>. {profile ? <>That folder is in your <span dir="auto" className="text-ink">{profile.name}</span> profile.</> : 'That folder is in another profile.'}
      </span>
      {profile && onContinue && (
        <button
          type="button"
          className="btn btn-ghost shrink-0 px-2 py-1 text-xs"
          disabled={busy}
          title={`Start a chat in ${profile.name} with your last message, ready to send`}
          onClick={onContinue}
          data-continue-in-profile
        >
          Continue in {profile.name}
        </button>
      )}
    </div>
  );
}
