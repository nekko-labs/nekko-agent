import { useEffect, useState } from 'react';
import type { ChatProject, SessionSummary } from '@nekko-agent/shared';

/** Look up only visible local rows; don't send transcript paths over the bridge. */
export function useChatProject(session: Pick<SessionSummary, 'id' | 'updatedAt' | 'workspaceId'> | undefined, revision = 0): ChatProject | null {
  const { id, updatedAt, workspaceId } = session ?? {};
  const [result, setResult] = useState<{ id: string; workspaceId: string | undefined; project: ChatProject | null }>();
  useEffect(() => {
    if (!id) return;
    let current = true;
    void window.nekko?.getChatProject?.(id).then((project) => {
      if (current) setResult({ id, workspaceId, project });
    }).catch(() => {
      if (current) setResult({ id, workspaceId, project: null });
    });
    return () => { current = false; };
  }, [id, updatedAt, workspaceId, revision]);
  return result && result.id === id && result.workspaceId === workspaceId ? result.project : null;
}
