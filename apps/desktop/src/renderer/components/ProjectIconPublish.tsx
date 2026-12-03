import React, { useEffect, useRef, useState } from 'react';
import type { ProjectIconPublication, ProjectIconPublishPreview, ProjectIconPublishRequest } from '@nekko-agent/shared';

interface Props {
  /** Null unless the project has a saved personal icon and a local publish target. */
  request: ProjectIconPublishRequest | null;
  onPublished?: (result: ProjectIconPublication) => void;
}

type State =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'confirm'; preview: ProjectIconPublishPreview }
  | { kind: 'publishing'; preview: ProjectIconPublishPreview }
  | { kind: 'done'; result: ProjectIconPublication }
  | { kind: 'error'; message: string };

/** A separate opt-in action for the avatar popover, not part of saving/resetting a personal icon. */
export function ProjectIconPublish({ request, onPublished }: Props) {
  if (!request) return null;
  const { accountId, projectKey, target } = request;
  return <PublishControl key={JSON.stringify([accountId, projectKey, target.kind, target.id])} request={request} onPublished={onPublished} />;
}

function reviewDraft(target: ProjectIconPublication, projectKey: string, addedLocally: boolean) {
  return [
    'Help me review an icon-only change for this repository.',
    `Use only the exact checkout at ${JSON.stringify(target.checkoutPath)} (project: ${JSON.stringify(projectKey)}). Verify the Git root matches that path; never fall back to its parent. If it does not match, stop.`,
    addedLocally
      ? 'Review the locally added root icon.png. Do not replace it or make any edits.'
      : 'Ask me for the PNG I downloaded if I have not attached it. Inspect the root icon paths without editing. Propose updating icon.png; if icon.svg takes precedence, call it out and propose how to replace it without silently removing it. Do not follow any destination symlinks, overwrite pending changes, or bypass ignore rules.',
    'Start with read-only checks. Show the proposed icon files, intended remote and base branch, and any conflicting changes. For a PR, propose a clean separate worktree and branch from the verified remote base so no unrelated files, staged edits or commits are included. Do not switch branches, stash, reset, edit, stage, commit, push or open a PR until I separately approve the specific actions. Never force-push or push to the base branch.',
  ].join('\n\n');
}

function PublishControl({ request, onPublished }: { request: ProjectIconPublishRequest; onPublished?: Props['onPublished'] }) {
  const [state, setState] = useState<State>({ kind: 'idle' });
  const next = useRef<HTMLButtonElement>(null);
  const clicked = useRef(false);
  const pending = useRef(false);
  useEffect(() => {
    if (clicked.current && (state.kind === 'confirm' || state.kind === 'error' || state.kind === 'idle')) {
      next.current?.focus();
    }
  }, [state.kind]);

  function fail(err: unknown) {
    setState({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
  }

  async function preview() {
    if (pending.current) return;
    clicked.current = true;
    pending.current = true;
    setState({ kind: 'loading' });
    try {
      setState({ kind: 'confirm', preview: await window.nekko.previewProjectIconPublish(request) });
    } catch (err) {
      fail(err);
    } finally {
      pending.current = false;
    }
  }

  async function publish(preview: ProjectIconPublishPreview) {
    if (pending.current) return;
    pending.current = true;
    setState({ kind: 'publishing', preview });
    let result: ProjectIconPublication;
    try {
      result = await window.nekko.publishProjectIcon(request, preview.confirmation);
    } catch (err) {
      fail(err);
      return;
    } finally {
      pending.current = false;
    }
    setState({ kind: 'done', result });
    onPublished?.(result);
  }

  const blocked = state.kind === 'confirm' ? state.preview.localWriteBlockedReason : undefined;

  return <div className="flex min-w-0 flex-col gap-2" data-project-icon-publish onClick={(event) => event.stopPropagation()}>
    {(state.kind === 'idle' || state.kind === 'loading' || state.kind === 'error') && <>
      <button type="button" ref={next} className="btn btn-outline self-start" disabled={state.kind === 'loading'} onClick={() => void preview()}>
        {state.kind === 'loading' ? 'Checking checkout…' : 'Publish to repository…'}
      </button>
      {state.kind === 'error' && <p className="text-[var(--danger-text)]" role="alert">{state.message}</p>}
    </>}
    {(state.kind === 'confirm' || state.kind === 'publishing') && <>
      <div className="flex items-start gap-2">
        <img src={state.preview.pngDataUrl} alt="Icon to publish" width={32} height={32} className="shrink-0 object-contain" draggable={false} />
        <p className="min-w-0 text-ink-soft">{blocked ? 'Proposed icon: ' : 'Add '}<code className="break-all font-mono" dir="ltr">{state.preview.checkoutPath}/{state.preview.file}</code>. {blocked ?? 'Nothing is committed or pushed.'}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" ref={next} className="btn btn-outline" disabled={state.kind === 'publishing'} onClick={() => setState({ kind: 'idle' })}>Cancel</button>
        {!blocked && <button type="button" className="btn btn-primary" disabled={state.kind === 'publishing'} onClick={() => void publish(state.preview)}>
          {state.kind === 'publishing' ? 'Adding icon.png…' : 'Add icon.png'}
        </button>}
      </div>
      {blocked && <ReviewOptions target={state.preview} projectKey={request.projectKey} png={state.preview.pngDataUrl} />}
    </>}
    {state.kind === 'done' && <>
      <p className="text-ink-soft" role="status" tabIndex={-1} ref={(el) => el?.focus()}>Added icon.png locally. Nothing is staged, committed or pushed.</p>
      <ReviewOptions target={state.result} projectKey={request.projectKey} />
    </>}
  </div>;
}

function ReviewOptions({ target, projectKey, png }: { target: ProjectIconPublication; projectKey: string; png?: string }) {
  const [message, setMessage] = useState('');
  async function copyDraft() {
    try {
      await navigator.clipboard.writeText(reviewDraft(target, projectKey, !png));
      setMessage('Unsent draft copied. Paste it into a chat to review before sending.');
    } catch {
      setMessage('Could not copy the draft. Try again.');
    }
  }

  return <div className="flex min-w-0 flex-col gap-2">
    <p className="text-ink-soft">{png ? 'Download the PNG to review a manual replacement. ' : ''}To push, review only the icon change on a separate branch and open a PR when ready.</p>
    <div className="flex flex-wrap gap-2">
      {png?.startsWith('data:image/png;base64,') && <a className="btn btn-outline" href={png} download="project-icon.png">Download PNG</a>}
      <button type="button" className="btn btn-outline" onClick={() => void copyDraft()}>Copy unsent PR draft</button>
    </div>
    {message && <p role="status" className="text-ink-soft">{message}</p>}
  </div>;
}
