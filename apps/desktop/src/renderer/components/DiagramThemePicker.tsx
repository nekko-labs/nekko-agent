import React from 'react';
import { GfIcon } from '../gentleface-icons.js';

const themes = ['Smart', 'Fun', 'Colorful', 'Flat'] as const;
export type DiagramTheme = typeof themes[number];

/** Use the platform picker for keyboard, touch and screen reader support. */
export function DiagramThemePicker({ value, onChange }: { value: DiagramTheme; onChange: (theme: DiagramTheme) => void }) {
  return <label title={`Diagram theme: ${value}`} className="relative grid min-w-7 place-items-center rounded-md bg-surface text-ink-soft hover:text-ink focus-within:ring-2 focus-within:ring-accent">
    <GfIcon name="palette" className="size-4" />
    <select aria-label="Diagram theme" value={value} className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      onChange={event => onChange(event.target.value as DiagramTheme)}>
      {themes.map(name => <option key={name} value={name}>{name}</option>)}
    </select>
  </label>;
}
