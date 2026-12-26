import React from 'react';
import { documentBlocks } from '../documentLines.js';

/**
 * A card's picture of a Markdown or text file: the top of the document on a sheet of paper that runs
 * off the bottom of the well. A page or design fills the well edge to edge instead. Plain text only:
 * no links, pictures or markup from the file.
 */
export function DocumentSheet({ path, content, note }: { path: string; content?: string; note?: string }) {
  const blocks = React.useMemo(() => content ? documentBlocks(path, content) : [], [path, content]);
  return <div className="artifact-render-thumb artifact-sheet-well h-[200px] w-full overflow-hidden" data-document-sheet aria-hidden>
    {blocks.length
      ? <div className="artifact-sheet">
        {blocks.map((block, i) => <p key={i} data-block={block.kind}>{block.text}</p>)}
      </div>
      : <span className="flex h-full items-center justify-center px-4 text-center text-xs text-ink-soft">{note}</span>}
  </div>;
}
