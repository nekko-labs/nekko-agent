import React from 'react';
import { BoltIcon, ClockIcon, PauseIcon, UserIcon } from '../../icons.js';
import { DEFAULT_HOURS, minutes, withinHours, type Hours } from '../../fleetHours.js';
import { tx } from '../../texts.js';
import { QuietTabs } from '../primitives/Quiet.js';

/** When a computer takes Fleet work, in one choice (#5796). */
export type When = 'always' | 'idle' | 'hours' | 'off';
export type Part = { takes: boolean; dedicated: boolean; hours?: Hours };
export const whenOf = (p: Part): When => !p.takes ? 'off' : p.hours ? 'hours' : p.dedicated ? 'always' : 'idle';
/** What a choice sets. Hours chosen before come back. */
export function partFor(when: When, before?: Hours): Part {
  if (when === 'off') return { takes: false, dedicated: false, hours: before };
  if (when === 'hours') return { takes: true, dedicated: true, hours: before ?? DEFAULT_HOURS };
  return { takes: true, dedicated: when === 'always', hours: undefined };
}

export function WhenIcon({ when, className = 'h-3.5 w-3.5' }: { when: When; className?: string }) {
  const Icon = { always: BoltIcon, idle: UserIcon, hours: ClockIcon, off: PauseIcon }[when];
  return <Icon className={className} aria-hidden />;
}
export const whenWord = (when: When): string => ({ always: tx('Always on'), idle: tx('When free'), hours: tx('Set hours'), off: tx('Never') })[when];

export function WhenPicker({ name, value, onChange }: { name: string; value: When; onChange: (w: When) => void }) {
  return <QuietTabs<When> role="radiogroup" className="fleet-when" label={tx('When {name} works', { name })} value={value} onChange={onChange}
    items={(['always', 'idle', 'hours', 'off'] as const).map((w) => ({ value: w, label: whenWord(w), icon: <WhenIcon when={w} /> }))} />;
}

/** The week from Monday, as `Date.getDay` numbers. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const dayName = (day: number, style: 'narrow' | 'long') => new Date(2024, 0, 7 + day).toLocaleDateString([], { weekday: style });

export function HoursEditor({ name, value, onChange }: { name: string; value: Hours; onChange: (h: Hours) => void }) {
  const from = minutes(value.from), to = minutes(value.to);
  const overnight = from !== null && to !== null && to < from;
  const time = (k: 'from' | 'to', label: string) => <input type="time" className="quiet-field w-auto! text-xs" aria-label={label} value={value[k]} onChange={(e) => { if (e.target.value) onChange({ ...value, [k]: e.target.value }); }} />;
  return <div className="fleet-hours" role="group" aria-label={tx('Hours {name} works', { name })} data-fleet-hours>
    <div className="flex flex-wrap gap-1">
      {WEEK.map((d) => { const on = value.days.includes(d); return <button key={d} type="button" className="fleet-day" aria-pressed={on} aria-label={dayName(d, 'long')} onClick={() => onChange({ ...value, days: on ? value.days.filter((x) => x !== d) : [...value.days, d].sort() })}>{dayName(d, 'narrow')}</button>; })}
    </div>
    <div className="mt-2 flex items-center gap-2 text-xs text-ink-soft">{time('from', tx('Starts'))}{tx('to|between two times')}{time('to', tx('Ends'))}</div>
    <p className="mt-2 text-xs text-ink-faint">{!value.days.length ? tx('Choose at least one day.') : `${overnight ? `${tx('Overnight.')} ` : ''}${withinHours(value) ? tx('It takes work now.') : tx('It takes no work now.')} ${tx('It still steps aside when someone uses it.')}`}</p>
  </div>;
}
