import React, { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronIcon, CloseIcon, InfoIcon, SearchIcon } from '../../icons.js';
import { lowerLabel, tx } from '../../texts.js';

/** The (i) beside a name. It opens the words under the row, so they can be read while the setting is changed, on touch too. */
function InfoButton({ label, open, controls, onToggle }: { label: string; open: boolean; controls: string; onToggle: () => void }) {
  const name = tx('What {label} does', { label: lowerLabel(label) });
  return <button type="button" className="cfg-i" aria-label={name} title={name} aria-expanded={open} aria-controls={controls} data-explain onClick={(e) => { e.stopPropagation(); onToggle(); }}><InfoIcon aria-hidden="true" /></button>;
}

/** Content that opens and closes in place by its height. Closed, nothing in it can be reached. */
export function Fold({ open, id, children, ...data }: { open: boolean; id?: string; children: ReactNode; [data: `data-${string}`]: string | undefined }) {
  return <div className="cfg-fold" id={id} data-open={open || undefined} inert={!open} {...data}><div>{children}</div></div>;
}

/** A name, its (i) and what the (i) opens: for a heading over tiles. */
export function Explained({ label, info, heading = false, icon, trailing }: { label: string; info: ReactNode; heading?: boolean; icon?: ReactNode; trailing?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <>
    <div className={heading ? 'cfg-lab' : 'cfg-row'}>
      {icon && <span className="cfg-ic" data-icon-hover>{icon}</span>}
      <span className="cfg-name">{label}<InfoButton label={label} open={open} controls={id} onToggle={() => setOpen((o) => !o)} /></span>
      {trailing}
    </div>
    <Fold open={open} id={id}><div className={`cfg-why ${icon ? 'is-in' : ''}`}>{info}</div></Fold>
  </>;
}

export function Switch({ on, label, disabled, onClick }: { on: boolean; label: string; disabled?: boolean; onClick: () => void }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className="quiet-switch" disabled={disabled} onClick={onClick} />;
}

/** One setting that is on or off. `sub` is the one line that matters now; the rest waits behind the (i). */
export function SwitchRow({ icon, label, info, sub, on, disabled = false, onToggle, ...data }: {
  icon: ReactNode; label: string; info?: ReactNode; sub?: ReactNode; on: boolean; disabled?: boolean; onToggle: () => void; [data: `data-${string}`]: string | boolean | undefined;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <>
    <div className="cfg-row" {...data} data-off={disabled || undefined}>
      <span className="cfg-ic" data-icon-hover>{icon}</span>
      <span className="cfg-g">
        <span className="cfg-name">{label}{info && <InfoButton label={label} open={open} controls={id} onToggle={() => setOpen((o) => !o)} />}</span>
        {sub && <span className="cfg-s">{sub}</span>}
      </span>
      <Switch on={on} label={label} disabled={disabled} onClick={onToggle} />
    </div>
    {info && <Fold open={open} id={id}><div className="cfg-why is-in">{info}</div></Fold>}
  </>;
}

/** A row that opens a panel beside it, with what is set there. */
export function GoRow({ icon, label, meta, changed, open, onOpen, ...data }: {
  icon?: ReactNode; label: string; meta?: ReactNode; /** Something here is not as it comes. */ changed?: boolean; open: boolean; onOpen: () => void; [data: `data-${string}`]: string | undefined;
}) {
  return <button type="button" className="cfg-row is-go" aria-expanded={open} aria-haspopup="dialog" onClick={onOpen} {...data}>
    {icon && <span className="cfg-ic" data-icon-hover>{icon}</span>}
    <span className="cfg-g cfg-t">{label}</span>
    <span className={`cfg-meta ${changed ? 'text-accent' : ''}`}>{meta}</span>
    <ChevronIcon className="cfg-chev" aria-hidden="true" />
  </button>;
}

export interface TileOption<T extends string> { id: T; label: string; icon?: ReactNode; title?: string; disabled?: boolean; data?: Record<string, string>; draggable?: boolean }

/** One choice of a few. The highlight slides to the one picked. */
export function Tiles<T extends string>({ label, value, options, onPick, layout = 'row', disabled = false, onPointerDown, onMenu }: {
  label: string; value: T; options: readonly TileOption<T>[]; onPick: (id: T) => void;
  /** `row` side by side, `list` one under another, `grid` four to a row. */
  layout?: 'row' | 'list' | 'grid'; disabled?: boolean;
  onPointerDown?: React.PointerEventHandler<HTMLElement>; onMenu?: (id: T, x: number, y: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<React.CSSProperties | null>(null);
  const order = options.map((o) => `${o.id}:${o.label}`).join('|');
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const place = () => {
      const on = el.querySelector<HTMLElement>('[aria-checked="true"]');
      // Hidden or not laid out yet: the tile keeps its own highlight.
      if (!on?.offsetWidth) { setPill(null); return; }
      const next = { width: on.offsetWidth, height: on.offsetHeight, transform: `translate(${on.offsetLeft}px, ${on.offsetTop}px)` };
      setPill((o) => (o && o.width === next.width && o.height === next.height && o.transform === next.transform ? o : next));
    };
    place();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [value, order, layout]);
  return <div ref={box} className={`cfg-tiles is-${layout}`} role="radiogroup" aria-label={label} data-slides={pill ? '' : undefined} onPointerDown={onPointerDown}
    style={layout === 'grid' ? { gridTemplateColumns: `repeat(${Math.min(4, options.length)}, minmax(0, 1fr))` } : undefined}>
    {pill && <i aria-hidden="true" className="cfg-pill" style={pill} />}
    {options.map((o) => <button key={o.id} type="button" role="radio" aria-checked={value === o.id} title={o.title} disabled={disabled || o.disabled} data-drag-id={o.draggable ? o.id : undefined} {...o.data}
      onClick={() => onPick(o.id)}
      onContextMenu={onMenu ? (e) => { e.preventDefault(); e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); const key = !e.clientX && !e.clientY; onMenu(o.id, key ? r.left + 12 : e.clientX, key ? r.bottom : e.clientY); } : undefined}>
      {o.icon}<span>{o.label}</span>
    </button>)}
  </div>;
}

export function IconButton({ label, title = label, children, className = '', ...rest }: { label: string; title?: string; className?: string } & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'title'>) {
  return <button type="button" className={`cfg-ib ${className}`} aria-label={label} title={title} {...rest}>{children}</button>;
}

/** The head of a side panel: back on a narrow window, the title, whether it always shows, and ×. */
export function PaneHead({ title, info, kept, onKeep, onBack, onClose }: { title: string; info?: ReactNode; kept?: boolean; onKeep?: () => void; onBack?: () => void; onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <>
    <div className="cfg-head">
      {onBack && <IconButton label={tx('Back')} onClick={onBack} data-cfg-back><ChevronIcon className="rotate-180" aria-hidden="true" /></IconButton>}
      <h3>{title}</h3>
      {info && <InfoButton label={title} open={open} controls={id} onToggle={() => setOpen((o) => !o)} />}
      {onKeep && <button type="button" role="switch" aria-checked={!!kept} className="cfg-keep" title={tx('Keep {name} open every time', { name: title })} onClick={onKeep} data-cfg-keep>{tx('Always show')}<i aria-hidden="true" /></button>}
      {onClose && <IconButton label={tx('Close {name}', { name: title })} title={tx('Close')} onClick={onClose} data-cfg-pane-close><CloseIcon aria-hidden="true" /></IconButton>}
    </div>
    {info && <Fold open={open} id={id}><div className="cfg-why">{info}</div></Fold>}
  </>;
}

export function Find({ label, value, onChange, autoFocus }: { label: string; value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return <label className="cfg-find"><SearchIcon aria-hidden="true" /><input type="text" value={value} placeholder={label} aria-label={label} autoFocus={autoFocus} onChange={(e) => onChange(e.target.value)}
    onKeyDown={(e) => { if (e.key === 'Escape' && value) { e.stopPropagation(); onChange(''); } }} data-cfg-find /></label>;
}

/** A group of rows that folds, with how many there are. */
export function Group({ icon, label, count, open, onToggle, children, ...data }: { icon?: ReactNode; label: string; count: ReactNode; open: boolean; onToggle: () => void; children: ReactNode; [data: `data-${string}`]: string | undefined }) {
  const id = useId();
  return <div {...data}>
    <button type="button" className="cfg-row is-go" aria-expanded={open} aria-controls={id} onClick={onToggle}>
      {icon && <span className="cfg-ic" data-icon-hover>{icon}</span>}
      <span className="cfg-g cfg-t">{label}</span><span className="cfg-meta">{count}</span>
      <ChevronIcon className="cfg-chev is-turn" aria-hidden="true" />
    </button>
    <Fold open={open} id={id}>{children}</Fold>
  </div>;
}

/** Taking something away for good asks first, where the button was. */
export function ConfirmButton({ label, question, icon, onConfirm, ...data }: { label: string; question: string; icon?: ReactNode; onConfirm: () => void | Promise<void>; [data: `data-${string}`]: string | undefined }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!asking) return <button type="button" className="cfg-b is-danger" onClick={() => setAsking(true)} {...data}>{icon}{label}</button>;
  return <div className="cfg-ask" role="alertdialog" aria-label={question} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setAsking(false); } }} data-cfg-ask>
    <p>{question}</p>
    <span><button type="button" autoFocus className="cfg-b" disabled={busy} onClick={() => setAsking(false)}>{tx('Cancel')}</button>
      <button type="button" className="cfg-b text-danger-text" disabled={busy} data-cfg-confirm onClick={() => { setBusy(true); void Promise.resolve(onConfirm()).finally(() => { setBusy(false); setAsking(false); }); }}>{label}</button></span>
  </div>;
}

/** One fact in a detail panel. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>;
}
