import React from 'react';

/**
 * A reply's file cards, drawn where the reply talks about them (#4639): a chat
 * supplies how to find the files a block points at and how to draw their cards,
 * and each card follows the first block that names its file. Supplied only for
 * an agent's reply in a chat, so a document or your own message never gets one.
 */
export interface ReplyCards<T extends { path: string; inlineImage?: boolean } = { path: string; inlineImage?: boolean }> {
  /** The files one block of the reply points at, in the order it reads. */
  find(src: string): T[];
  /** The cards for a block's files. */
  render(artifacts: T[]): React.ReactNode;
}
export const ReplyArtifactCards = React.createContext<ReplyCards | null>(null);

/** Which text segments carry which cards: each file once, after the first block that names it. */
export function cardsBySegment<T extends { path: string; inlineImage?: boolean }>(srcs: string[], find: (src: string) => T[]): T[][] {
  const per = srcs.map(find);
  // A picture the reply draws itself needs no card, wherever it draws it.
  const drawn = new Set(per.flat().filter((a) => a.inlineImage).map((a) => a.path.toLowerCase()));
  const seen = new Set<string>();
  return per.map((list) => list.filter((a) => {
    const key = a.path.toLowerCase();
    if (drawn.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  }));
}
