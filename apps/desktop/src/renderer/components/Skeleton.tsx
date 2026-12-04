import type { ReactNode } from 'react';
import { HairlineSkeleton } from './HairlineSkeleton.js';

/**
 * Loading skeletons in the shape of what is loading: a chat's transcript, a
 * list of rows, a whole page. Each piece is a HairlineSkeleton, staggered so the
 * pieces type in reading order; the group announces itself once to a screen reader and
 * waits a beat before it shows, so a load that lands quickly never flashes one.
 */

/** Line widths that vary from line to line, the same on every paint. */
const LINE_WIDTHS = ['88%', '76%', '52%', '82%', '64%', '71%', '46%', '79%'];
const ROW_WIDTHS = ['62%', '48%', '74%', '55%', '68%', '41%', '58%', '70%'];

export function SkeletonGroup({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <div className={`skeleton-group ${className ?? ''}`} role="status" aria-label={label} aria-busy="true" data-skeleton>{children}</div>;
}

/** A question on the right and a three-line reply on the left, `count` times. */
function Exchanges({ count }: { count: number }) {
  return <>
    {Array.from({ length: count }, (_, i) => (
      <div key={i} className="flex flex-col gap-5">
        <div className="flex justify-end"><HairlineSkeleton className="h-8 rounded-2xl" index={i * 4} style={{ width: i % 2 ? '34%' : '46%' }} /></div>
        <div className="flex flex-col gap-2">
          {LINE_WIDTHS.slice((i % 2) * 3, (i % 2) * 3 + 3).map((width, j) => <HairlineSkeleton key={j} className="h-4 rounded-md" index={i * 4 + j + 1} style={{ width }} />)}
        </div>
      </div>
    ))}
  </>;
}

/** One row: a glyph and a title, on the row rhythm (40 on a page, 32 dense). `order` is where it types in among its group's pieces. */
function Row({ index, order = index, dense = false }: { index: number; order?: number; dense?: boolean }) {
  return (
    <div className={`flex items-center gap-2 px-3 ${dense ? 'h-8' : 'h-10'}`}>
      <HairlineSkeleton className="h-4 w-4 shrink-0 rounded" index={order} />
      <HairlineSkeleton className="h-4 rounded-md" index={order + 1} style={{ width: ROW_WIDTHS[index % ROW_WIDTHS.length] }} />
    </div>
  );
}

/** A chat still loading its messages. */
export function TranscriptSkeleton({ label = 'Loading this chat', exchanges = 2, className }: { label?: string; exchanges?: number; className?: string }) {
  return <SkeletonGroup label={label} className={`flex flex-col gap-5 ${className ?? ''}`}><Exchanges count={exchanges} /></SkeletonGroup>;
}

/** Rows still loading, such as the chat list before it first arrives. */
export function RowsSkeleton({ label, rows = 5, dense = false, className }: { label: string; rows?: number; dense?: boolean; className?: string }) {
  return (
    <SkeletonGroup label={label} className={className}>
      {Array.from({ length: rows }, (_, i) => <Row key={i} index={i} dense={dense} />)}
    </SkeletonGroup>
  );
}

/** Text still loading in a pane (a file, a diff, a preview): lines of varying length. */
export function LinesSkeleton({ label, lines = 6, className }: { label: string; lines?: number; className?: string }) {
  return (
    <SkeletonGroup label={label} className={`flex flex-col gap-2 p-4 ${className ?? ''}`}>
      {Array.from({ length: lines }, (_, i) => <HairlineSkeleton key={i} className="h-4 rounded-md" index={i} style={{ width: LINE_WIDTHS[i % LINE_WIDTHS.length] }} />)}
    </SkeletonGroup>
  );
}

/**
 * A whole destination still loading: the Agents wall as its chat list beside a
 * transcript, every other page as a title over two groups of rows.
 */
export function ViewSkeleton({ view, agentPanel = true }: { view: string; agentPanel?: boolean }) {
  if (view === 'command') {
    return (
      <SkeletonGroup label="Loading your agents" className="flex min-h-0 flex-1 gap-5 p-5">
        {agentPanel && <div className="hidden w-64 shrink-0 flex-col md:flex">
          {Array.from({ length: 6 }, (_, i) => <Row key={i} index={i} />)}
        </div>}
        <div className="flex min-w-0 flex-1 justify-center pt-10">
          <div className="flex w-full max-w-[720px] flex-col gap-5"><Exchanges count={2} /></div>
        </div>
      </SkeletonGroup>
    );
  }
  return (
    <SkeletonGroup label="Loading this page" className="mx-auto flex w-full max-w-[720px] flex-col gap-5 p-5">
      <HairlineSkeleton className="h-6 w-40 rounded-md" />
      {[0, 1].map((g) => (
        <div key={g} className="flex flex-col gap-2">
          <HairlineSkeleton className="h-4 w-24 rounded-md" index={1 + g * 5} />
          {Array.from({ length: 4 }, (_, i) => <Row key={i} index={g * 3 + i} order={g * 5 + 2 + i} />)}
        </div>
      ))}
    </SkeletonGroup>
  );
}
