import React, { useEffect, useId, useRef, useState } from 'react';
import './chatGroupTagPicker.css';
import './pillList.css';
import { CloseIcon } from '../icons.js';
import { lowerLabel, tx } from '../texts.js';

export interface PickerItem {
  id: string;
  name: string;
  /** A second line under the name. */
  description?: string;
}

/** The items whose name or description contains the query, in the order given. */
export function filterPickerItems<T extends PickerItem>(items: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  return q ? items.filter((i) => i.name.toLowerCase().includes(q) || (i.description ?? '').toLowerCase().includes(q)) : [...items];
}

/**
 * A search field over a list of saved things (skills, prompts) with the ones
 * picked on top, each with an X to remove it, then the rest to add with a click
 * (Enter adds the first match), and a link out to the page that manages them.
 * A picked id that no longer exists still shows, so it can be removed.
 *
 * Keyboard: the list is one tab stop (a roving tabindex). Arrow Up/Down, Home and End move between
 * rows, Enter or Space adds or removes the focused row, and Arrow Down from the search lands on the
 * first row. Each remove button is a tab stop of its own and sits beside its row, not inside it (an
 * option holds no controls). When the row focus was on goes away, focus moves to the next row, or to
 * the search field when none is left.
 *
 * Add and remove are the caller's: the picker holds only the search text.
 */
export function SearchablePicker({ label, noun, items, selectedIds, onAdd, onRemove, onManage, manageLabel, prefix = '', emptyText, note, quickIds }: {
  /** Names the picker for assistive tech and its search field: "Skills". */
  label: string;
  /** One item: "skill", "prompt". */
  noun: 'skill' | 'prompt';
  items: readonly PickerItem[];
  /** The picked ids, in the order picked. */
  selectedIds: readonly string[];
  onAdd: (id: string) => void;
  onRemove: (id: string) => void;
  /** Jump to the page where the items are made and edited. */
  onManage: () => void;
  manageLabel: string;
  /** Shown before each name: the "/" of a skill. */
  prefix?: string;
  /** What to say when nothing is saved yet. */
  emptyText: string;
  /** A line of plain muted text above the search. */
  note?: string;
  /**
   * The ids to list, in this order, while the search is empty (the most used). Searching looks through
   * every item. Without it the whole list shows.
   */
  quickIds?: readonly string[];
}) {
  const uid = useId();
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  /** The row that holds the list's tab stop, and whether focus should follow it after the list changes. */
  const [activeId, setActiveId] = useState<string | null>(null);
  const refocus = useRef(false);
  const known = new Map(items.map((i) => [i.id, i]));
  const picked = selectedIds.map((id) => known.get(id) ?? { id, name: id, description: tx('No longer saved. Remove it.') });
  const chosen = new Set(selectedIds);
  const pickedShown = filterPickerItems(picked, query);
  const unpicked = items.filter((i) => !chosen.has(i.id));
  const quick = !query.trim() && quickIds ? quickIds.flatMap((id) => unpicked.find((i) => i.id === id) ?? []) : null;
  const available = quick ?? filterPickerItems(unpicked, query);
  const hidden = quick ? unpicked.length - quick.length : 0;
  const nothingSaved = items.length === 0 && picked.length === 0;
  const nothingMatches = !!query.trim() && !pickedShown.length && !available.length;

  const shownIds = [...pickedShown, ...available].map((i) => i.id);
  const tabStop = activeId && shownIds.includes(activeId) ? activeId : shownIds[0];
  // A row went (added, removed) and the focus went with it: land on a row, or on the search.
  const keptFocus = useRef(false);
  const shownKey = shownIds.join('|');
  useEffect(() => {
    if (!keptFocus.current) return;
    const at = document.activeElement;
    if (at && at !== document.body && listRef.current?.contains(at)) return;
    keptFocus.current = false;
    const row = tabStop ? listRef.current?.querySelector<HTMLElement>(`[data-picker-item="${CSS.escape(tabStop)}"]`) : null;
    (row ?? document.getElementById(`${uid}-search`))?.focus();
  }, [shownKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    listRef.current?.querySelector<HTMLElement>(`[data-picker-item="${CSS.escape(tabStop ?? '')}"]`)?.focus();
  });
  const rowEls = () => [...(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
  const focusRow = (el: HTMLElement | undefined) => { if (el) { setActiveId(el.getAttribute('data-picker-item')); el.focus(); } };
  const activate = (item: PickerItem, on: boolean) => {
    // The row leaves its place: focus goes to its neighbour once the list has changed.
    const i = shownIds.indexOf(item.id);
    setActiveId(shownIds[i + 1] ?? shownIds[i - 1] ?? null);
    refocus.current = true;
    keptFocus.current = true;
    if (on) onRemove(item.id); else onAdd(item.id);
  };
  const onRowKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // A key on the remove button is the button's own.
    if (e.target !== e.currentTarget) return;
    const rows = rowEls();
    const at = rows.indexOf(e.currentTarget);
    const go = (el: HTMLElement | undefined) => { e.preventDefault(); focusRow(el); };
    if (e.key === 'ArrowDown') go(rows[at + 1]);
    else if (e.key === 'ArrowUp') { if (at === 0) { e.preventDefault(); document.getElementById(`${uid}-search`)?.focus(); } else go(rows[at - 1]); }
    else if (e.key === 'Home') go(rows[0]);
    else if (e.key === 'End') go(rows[rows.length - 1]);
    else if (e.key === 'Enter' || e.key === ' ' || ((e.key === 'Delete' || e.key === 'Backspace') && chosen.has(e.currentTarget.getAttribute('data-picker-item') ?? ''))) {
      e.preventDefault();
      const item = [...picked, ...available].find((x) => x.id === e.currentTarget.getAttribute('data-picker-item'));
      if (item) activate(item, chosen.has(item.id));
    }
  };

  const row = (item: PickerItem, on: boolean) => (
    <div key={item.id} role="presentation" className="chat-picker-row">
      <div
        role="option"
        aria-selected={on}
        tabIndex={item.id === tabStop ? 0 : -1}
        onKeyDown={onRowKey}
        className="chat-picker-option"
        data-picker-item={item.id}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => activate(item, on)}
        title={item.description}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate">{prefix}{item.name}</span>
          {item.description && <span className="pill-picker-sub block">{item.description}</span>}
        </span>
        {!on && <span className="chat-picker-lead" aria-hidden>+</span>}
      </div>
      {on && (
        <button
          type="button"
          className="pill-list-pop-x chat-picker-row-x"
          aria-label={tx('Remove {name}', { name: item.name })}
          title={noun === 'skill' ? tx('Remove skill') : tx('Remove prompt')}
          data-picker-remove={item.id}
          onClick={() => activate(item, true)}
        >
          <CloseIcon className="h-3 w-3" />
        </button>
      )}
    </div>
  );

  return (
    <div className="chat-picker" data-searchable-picker={noun}>
      {note && <p className="pill-picker-note">{note}</p>}
      <input
        type="text"
        aria-label={tx('Search {name}', { name: lowerLabel(label) })}
        id={`${uid}-search`}
        aria-controls={`${uid}-list`}
        className="quiet-field w-full text-xs"
        placeholder={tx('Search {name}', { name: lowerLabel(label) })}
        value={query}
        data-picker-search
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && shownIds.length) { e.preventDefault(); focusRow(rowEls()[0]); }
          else if (e.key === 'Enter' && available[0]) { e.preventDefault(); onAdd(available[0].id); setQuery(''); }
        }}
      />
      <div ref={listRef} id={`${uid}-list`} role="listbox" aria-label={label} aria-multiselectable="true" className="chat-picker-list">
        {nothingSaved && <p className="chat-picker-empty">{emptyText}</p>}
        {pickedShown.length > 0 && (
          <div role="group" aria-label={tx('Added {name}', { name: lowerLabel(label) })} className="chat-picker-section" data-picker-section="added">
            <div className="chat-picker-label">{tx('Added')}</div>
            {pickedShown.map((i) => row(i, true))}
          </div>
        )}
        {available.length > 0 && (
          <div role="group" aria-label={tx('Add {name}', { name: lowerLabel(label) })} className="chat-picker-section" data-picker-section="available">
            {available.map((i) => row(i, false))}
          </div>
        )}
        {hidden > 0 && <p className="pill-picker-note" data-picker-more>{tx('Search to find {n} more.', { n: hidden })}</p>}
        {nothingMatches && <p className="chat-picker-empty">{tx('Nothing matches.')}</p>}
      </div>
      <button type="button" className="pill-picker-link" data-picker-manage onClick={onManage}>{manageLabel}</button>
    </div>
  );
}
