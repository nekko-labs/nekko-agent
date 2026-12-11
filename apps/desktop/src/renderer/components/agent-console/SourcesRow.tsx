import { memo, useState } from 'react';
import type { ReplySource } from '@nekko-agent/shared';

/** Pills shown before the rest fold behind a "+N". */
export const SOURCES_SHOWN = 6;

const open = (url: string) => { void window.nekko?.openPath(url).catch(() => {}); };

/**
 * The pages a reply drew on (#4677): numbered pills under the reply, in the
 * order the turn read them, filling in while it is still searching. Each pill
 * is the site's initial, its number and its bare host; hovering shows the page
 * title and address, clicking opens it in the browser. No favicons: fetching
 * one would tell the site you read it, so the initial stands in.
 */
export const SourcesRow = memo(function SourcesRow({ sources }: { sources: readonly ReplySource[] }) {
  const [all, setAll] = useState(false);
  if (!sources.length) return null;
  const shown = all || sources.length <= SOURCES_SHOWN + 1 ? sources : sources.slice(0, SOURCES_SHOWN);
  const hidden = sources.length - shown.length;
  return (
    <div className="reply-sources" data-reply-sources>
      <div className="reply-sources-label">Sources</div>
      <ol className="reply-sources-list">
        {shown.map((s, i) => (
          <li key={s.url}>
            <a href={s.url} className="reply-source" title={s.title ? `${s.title}\n${s.url}` : s.url}
              onClick={(e) => { e.preventDefault(); open(s.url); }}>
              <span className="reply-source-initial" aria-hidden="true">{(s.host[0] ?? '?').toUpperCase()}</span>
              <span className="reply-source-n">{i + 1}</span>
              <span className="reply-source-host">{s.host}</span>
            </a>
          </li>
        ))}
        {hidden > 0 && (
          <li>
            <button type="button" className="reply-source reply-source-more" onClick={() => setAll(true)} aria-label={`Show ${hidden} more sources`}>+{hidden}</button>
          </li>
        )}
      </ol>
    </div>
  );
});
