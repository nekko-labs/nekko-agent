import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ENGINES, engineForFormat, type EngineId, type EngineInfo, type ModelFormat } from '@nekko-agent/shared';
import { CheckIcon, ChevronDownIcon, ExternalIcon, InfoIcon } from '../../icons.js';
import { useFloatingMenu } from '../floatingMenu.js';
import { tx, useTexts, msg } from '../../texts.js';

/** Every engine, with the one that runs this file selected; the others say what they run. */
export function engineOptions(format: ModelFormat | undefined): Array<{ engine: EngineInfo; selected: boolean; disabled: boolean }> {
  const current = engineForFormat(format);
  return ENGINES.map((engine) => ({ engine, selected: engine.id === current, disabled: engine.id !== current }));
}

const openDocs = (url: string) => { void window.nekko.openPath(url).catch(() => undefined); };

/**
 * The Engine row at the top of Load settings. The engine follows the file, so
 * only the one that runs this model can be picked; the list is there to show
 * what else exists and what each needs. Info, on any option or beside the
 * value, opens a side-by-side comparison without picking or closing anything.
 */
export function EnginePicker({ format, children }: { format?: ModelFormat; children?: ReactNode }) {
  useTexts();
  const options = engineOptions(format);
  const selected = options.find((o) => o.selected)!.engine;
  const [open, setOpen] = useState(false);
  const [compare, setCompare] = useState<EngineId | null>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const id = useId();
  const inPopover = open && compare !== null;
  const style = useFloatingMenu(open, anchor, inPopover ? 720 : 400, inPopover ? 880 : 360);

  const close = (refocus = true) => {
    setOpen(false);
    setCompare(null);
    if (refocus) trigger.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!pop.current?.contains(t) && !anchor.current?.contains(t)) close(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  // Land on the selected option, as a native select does.
  useEffect(() => {
    if (open) pop.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')?.focus();
  }, [open]);

  const onListKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    const items = [...(pop.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
      : (at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    e.preventDefault();
    items[next]?.focus();
  };

  return (
    <div className="mt-4" data-engine-row>
      <div ref={anchor} className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium" id={`${id}-label`}>{tx('Engine')}</span>
        <div className="flex min-w-0 items-center gap-1">
          <button ref={trigger} type="button" className="quiet-field flex min-w-0 items-center gap-2 text-xs"
            aria-haspopup="listbox" aria-expanded={open} aria-labelledby={`${id}-label ${id}-value`}
            onClick={() => (open ? close() : (setCompare(null), setOpen(true)))}
            onKeyDown={(e) => { if (e.key === 'ArrowDown' && !open) { e.preventDefault(); setCompare(null); setOpen(true); } }}
            data-engine-trigger>
            <span id={`${id}-value`} className="truncate text-ink">{selected.name}</span>
            <ChevronDownIcon className="h-3.5 w-3.5 shrink-0 text-ink-faint" aria-hidden="true" />
          </button>
          <InfoButton engine={selected} pressed={!open && compare === selected.id}
            onPress={() => { setOpen(false); setCompare((c) => (c === selected.id && !open ? null : selected.id)); }} />
        </div>
      </div>
      {children}
      {!open && compare && <div className="mt-(--q-inline)"><EngineCompare highlight={compare} /></div>}
      {open && createPortal(
        <div ref={pop} className="quiet-popover engine-picker-pop fixed z-[1000] flex flex-col overflow-y-auto p-2" style={style} onKeyDown={onListKey} data-engine-picker>
          <div role="listbox" aria-label={tx('Engine')} className="flex flex-col">
            {options.map(({ engine, selected: on, disabled }) => (
              <div key={engine.id} className="flex w-full min-w-0 items-center rounded-lg">
                <button type="button" role="option" aria-selected={on} aria-disabled={disabled || undefined}
                  className={`quiet-row min-w-0 flex-1 text-xs ${disabled ? 'cursor-default' : ''}`}
                  onClick={() => { if (!disabled) close(); }} data-engine-option={engine.id}>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className={`truncate font-medium ${disabled ? 'text-ink-faint' : on ? 'text-accent' : 'text-ink'}`}>{engine.name}</span>
                    <span className="truncate text-2xs text-ink-faint">{engine.runs}</span>
                  </span>
                  {on && <CheckIcon className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />}
                </button>
                <InfoButton engine={engine} pressed={compare === engine.id}
                  onPress={() => setCompare((c) => (c === engine.id ? null : engine.id))} />
              </div>
            ))}
          </div>
          {compare && <div className="mt-(--q-inline) px-1 pb-1"><EngineCompare highlight={compare} /></div>}
        </div>,
        document.body,
      )}
    </div>
  );
}

function InfoButton({ engine, pressed, onPress }: { engine: EngineInfo; pressed: boolean; onPress: () => void }) {
  return (
    <button type="button" className={`shrink-0 rounded-md p-2 ${pressed ? 'text-accent' : 'text-ink-soft hover:text-ink'}`}
      aria-label={tx('Compare engines: about {name}', { name: engine.name })} aria-pressed={pressed} title={tx('About {name}', { name: engine.name })}
      // Its own control: never the option's click, never the outside-click close.
      onClick={(e) => { e.stopPropagation(); onPress(); }} data-engine-info={engine.id}>
      <InfoIcon className="h-4 w-4" />
    </button>
  );
}

const FACTS: Array<[keyof EngineInfo, string]> = [
  ['files', msg('Runs')], ['where', msg('Where')], ['how', msg('How it works')], ['bestFor', msg('Best for')],
  ['speed', msg('Speed')], ['memory', msg('Memory')], ['disk', msg('Disk')], ['setup', msg('Setup')],
];

/** All engines side by side, this one highlighted, with the docs one tap away. */
export function EngineCompare({ highlight }: { highlight: EngineId }) {
  useTexts();
  const ref = useRef<HTMLDivElement>(null);
  // Stacked on a narrow screen, the highlighted engine can sit below the fold.
  useEffect(() => { ref.current?.querySelector('[aria-current]')?.scrollIntoView?.({ block: 'nearest' }); }, [highlight]);
  return (
    <div ref={ref} className="engine-compare @container" data-engine-compare>
      <div className="grid grid-cols-1 gap-2 @xl:grid-cols-3">
        {ENGINES.map((e) => {
          const on = e.id === highlight;
          return (
            <section key={e.id} className="rounded-lg p-2" style={on ? { background: 'var(--accent-soft)' } : undefined}
              aria-current={on || undefined} data-engine-column={e.id}>
              <h4 className={`text-xs font-medium ${on ? 'text-accent' : 'text-ink'}`}>{e.name}</h4>
              <dl className="mt-(--q-inline) space-y-2">
                {FACTS.map(([key, label]) => (
                  <div key={key}>
                    <dt className="text-2xs text-ink-faint">{tx(label)}</dt>
                    <dd className="mt-(--q-tight) text-xs text-ink-soft">{e[key]}</dd>
                  </div>
                ))}
              </dl>
            </section>
          );
        })}
      </div>
      <a className="mt-(--q-inline) inline-flex items-center gap-1 px-2 text-xs text-accent hover:underline"
        href={ENGINES.find((e) => e.id === highlight)!.docsUrl} target="_blank" rel="noreferrer"
        onClick={(ev) => { ev.preventDefault(); openDocs(ENGINES.find((e) => e.id === highlight)!.docsUrl); }} data-engine-docs>
        {tx('Engines in the docs')} <ExternalIcon className="h-2.5 w-2.5" aria-hidden="true" />
      </a>
    </div>
  );
}
