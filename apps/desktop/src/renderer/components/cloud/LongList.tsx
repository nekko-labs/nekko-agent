import { useState, type ReactNode } from 'react';
import { tx } from '../../texts.js';
import { ROWS_SHOWN, findRows } from './orgModel.js';

interface Props<T> {
  items: T[];
  row: (item: T) => ReactNode;
  /** What the find field looks through. */
  text: (item: T) => string;
  /** The find field's label, "Find a computer". */
  find: string;
  className?: string;
  testId?: string;
}

/** A plain list; past `ROWS_SHOWN` rows it can be searched and draws a page at a time, so thousands stay quick. */
export function LongList<T>(p: Props<T>) {
  if (p.items.length <= ROWS_SHOWN) return <ul className={p.className} data-testid={p.testId}>{p.items.map(p.row)}</ul>;
  return <Searchable {...p} />;
}

function Searchable<T>({ items, row, text, find, className, testId }: Props<T>) {
  const [query, setQuery] = useState('');
  const [count, setCount] = useState(ROWS_SHOWN);
  const { rows, total } = findRows(items, query, text, count);
  return (
    <div className={className}>
      <input type="search" className="quiet-field w-full py-1.5 text-sm" placeholder={find} aria-label={find} value={query}
        onChange={(e) => { setQuery(e.target.value); setCount(ROWS_SHOWN); }} data-testid="long-list-find" />
      <ul className="mt-(--q-inline)" data-testid={testId}>{rows.map(row)}</ul>
      <div className="mt-(--q-inline) flex items-center gap-3">
        <span role="status" className="text-xs text-ink-faint" data-testid="long-list-count">{total === 0 ? tx('Nothing matches.') : tx('{n} of {total}', { n: rows.length, total })}</span>
        {rows.length < total && <button type="button" className="btn btn-ghost py-1! text-xs!" onClick={() => setCount(count + ROWS_SHOWN * 2)} data-testid="long-list-more">{tx('Show more')}</button>}
      </div>
    </div>
  );
}
