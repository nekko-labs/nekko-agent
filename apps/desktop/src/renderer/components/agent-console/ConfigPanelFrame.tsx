import React from 'react';
import { QuietTabs } from '../primitives/Quiet.js';
import './configurationsPanel.css';

/**
 * The shell every mode's Configurations panel draws in, inside the message
 * box above the draft: an optional task row, the settings (scrolling inside
 * with a soft fade past the panel's one fixed height) and the footer. Escape
 * folds it (spec/chat/chat-modes-and-configurations.md).
 */
export function ConfigPanelFrame({ kind, busy, tasks, onFold, note, saved, children }: {
  kind: 'voice' | 'photo' | 'video';
  busy?: boolean;
  tasks?: React.ReactNode;
  onFold?: () => void;
  /** One faint line in the footer that must stay visible (a task that cannot run yet). */
  note?: React.ReactNode;
  /** The footer's Save as configuration and saved list. */
  saved?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section
      className="config-panel"
      data-configurations-panel={kind}
      data-busy={busy || undefined}
      aria-label="Configurations"
      onKeyDown={(e) => { if (e.key === 'Escape' && onFold) { e.stopPropagation(); onFold(); } }}
    >
      {tasks && <div className="config-panel-tasks">{tasks}</div>}
      <div className="config-panel-scroll">{children}</div>
      <footer className="config-panel-foot"><span>Applies to this chat</span>{note && <span className="min-w-0 truncate" data-config-note>{note}</span>}{saved}</footer>
    </section>
  );
}

/** A task the person does not pick: it follows what is in the box (a photo means Edit, or From a photo). */
export function AutoTasks<T extends string>({ items, value, label }: { items: ReadonlyArray<{ value: T; label: string }>; value: T; label: string }) {
  return (
    <QuietTabs
      items={items.map((i) => ({ ...i, disabled: i.value !== value, title: 'Follows whether a photo is in the box' }))}
      value={value}
      onChange={() => {}}
      label={label}
      role="radiogroup"
    />
  );
}

/** A persona's first letter on its round (or, for a model, rounded square) avatar. */
export function PersonaAvatar({ name, model }: { name: string; model?: boolean }) {
  return <span className="config-persona-avatar" data-model={model || undefined} aria-hidden="true">{(name.trim()[0] ?? '?').toUpperCase()}</span>;
}
