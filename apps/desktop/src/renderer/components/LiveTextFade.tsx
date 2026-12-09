import React from 'react';

/** Source offsets, not token nodes: a markdown delimiter can change the markup
 * around settled words without making those words new. Keep only recent batches. */
type Batch = { start: number; end: number; at: number };
export function useLiveTextBatches(text: string, from: number | undefined) {
  const committed = React.useRef<{ text: string; batches: Batch[] } | null>(null);
  const now = performance.now();
  const prev = committed.current;
  const batches = from === undefined ? [] : [
    ...(prev && text.startsWith(prev.text) ? prev.batches.filter(b => now - b.at < 160) : []),
    ...(from < text.length && prev?.text !== text ? [{ start: from, end: text.length, at: now }] : []),
  ];
  React.useLayoutEffect(() => { committed.current = { text, batches }; });
  return batches;
}

export function fadeLeaf(text: string, offset: number, batches: Batch[]) {
  const parts: React.ReactNode[] = [];
  let pos = 0;
  for (const batch of batches) {
    const start = Math.max(0, batch.start - offset), end = Math.min(text.length, batch.end - offset);
    if (end <= start) continue;
    if (start > pos) parts.push(text.slice(pos, start));
    parts.push(<span key={batch.start} className="live-text-append">{text.slice(start, end)}</span>);
    pos = end;
  }
  if (!parts.length) return text;
  if (pos < text.length) parts.push(text.slice(pos));
  return parts;
}
