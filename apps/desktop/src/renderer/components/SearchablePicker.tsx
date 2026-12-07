import React, { useId, useState } from 'react';
import './chatGroupTagPicker.css';
import './pillList.css';
import { CloseIcon } from '../icons.js';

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
 * Add and remove are the caller's: the picker holds only the search text.
 */
export function SearchablePicker({ label, noun, items, selectedIds, onAdd, onRemove, onManage, manageLabel, prefix = '', emptyText, note, quickIds }: {
  /** Names the picker for assistive tech and its search field: "Skills". */
  label: string;
  /** One item: "skill", "prompt". */
  noun: string;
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
  const known = new Map(items.map((i) => [i.id, i]));
  const picked = selectedIds.map((id) => known.get(id) ?? { id, name: id, description: `No longer saved. Remove it.` });
  const chosen = new Set(selectedIds);
  const pickedShown = filterPickerItems(picked, query);
  const unpicked = items.filter((i) => !chosen.has(i.id));
  const quick = !query.trim() && quickIds ? quickIds.flatMap((id) => unpicked.find((i) => i.id === id) ?? []) : null;
  const available = quick ?? filterPickerItems(unpicked, query);
  const hidden = quick ? unpicked.length - quick.length : 0;
  const nothingSaved = items.length === 0 && picked.length === 0;
  const nothingMatches = !!query.trim() && !pickedShown.length && !available.length;

  const row = (item: PickerItem, on: boolean) => (
    <div
      key={item.id}
      role="option"
      aria-selected={on}
      className="chat-picker-option"
      data-picker-item={item.id}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => (on ? onRemove(item.id) : onAdd(item.id))}
      title={item.description}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate">{prefix}{item.name}</span>
        {item.description && <span className="pill-picker-sub block">{item.description}</span>}
      </span>
      {on ? (
        <button
          type="button"
          tabIndex={-1}
          className="pill-list-pop-x"
          aria-label={`Remove ${item.name}`}
          title={`Remove ${noun}`}
          data-picker-remove={item.id}
          onClick={(e) => { e.stopPropagation(); onRemove(item.id); }}
        >
          <CloseIcon className="h-3 w-3" />
        </button>
      ) : <span className="chat-picker-lead" aria-hidden>+</span>}
    </div>
  );

  return (
    <div className="chat-picker" data-searchable-picker={noun}>
      {note && <p className="pill-picker-note">{note}</p>}
      <input
        type="text"
        aria-label={`Search ${label.toLowerCase()}`}
        aria-controls={`${uid}-list`}
        className="quiet-field w-full text-xs"
        placeholder={`Search ${label.toLowerCase()}`}
        value={query}
        data-picker-search
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && available[0]) { e.preventDefault(); onAdd(available[0].id); setQuery(''); }
        }}
      />
      <div id={`${uid}-list`} role="listbox" aria-label={label} aria-multiselectable="true" className="chat-picker-list">
        {nothingSaved && <p className="chat-picker-empty">{emptyText}</p>}
        {pickedShown.length > 0 && (
          <div role="group" aria-label={`Added ${label.toLowerCase()}`} className="chat-picker-section" data-picker-section="added">
            <div className="chat-picker-label">Added</div>
            {pickedShown.map((i) => row(i, true))}
          </div>
        )}
        {available.length > 0 && (
          <div role="group" aria-label={`Add ${label.toLowerCase()}`} className="chat-picker-section" data-picker-section="available">
            {available.map((i) => row(i, false))}
          </div>
        )}
        {hidden > 0 && <p className="pill-picker-note" data-picker-more>Search to find {hidden} more.</p>}
        {nothingMatches && <p className="chat-picker-empty">Nothing matches.</p>}
      </div>
      <button type="button" className="pill-picker-link" data-picker-manage onClick={onManage}>{manageLabel}</button>
    </div>
  );
}
