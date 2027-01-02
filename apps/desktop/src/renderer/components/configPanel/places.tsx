import React, { useEffect, useState, type ReactNode } from 'react';
import { computerIdOf, getExecutionMode, type CloudStatus, type Session } from '@nekko-agent/shared';
import { FleetColorIcon } from '../../navIcons.js';
import { CubeIcon, DotsIcon, FolderIcon, GripIcon, LaptopIcon, PinIcon, PlusIcon } from '../../icons.js';
import { fleetGate, useFleet, useFleetProfile } from '../../fleet.js';
import { refreshCatalog } from '../../sessionFolders.js';
import { openSettingsPage } from '../../settingsPage.js';
import { useStore, viewEnabled } from '../../store.js';
import { shownNow } from '../../simpleMode.js';
import { tx } from '../../texts.js';
import { ContextAction, ContextMenu } from '../ContextMenu.js';
import { ComputerGlyph, computerBlock, thisComputerName } from '../ComputerChip.js';
import { canMoveChat, moveBlankChat, routesThroughFleet } from '../RunOnPicker.js';
import { useDragOrder } from './dragOrder.js';
import { FLEET, HERE, SANDBOX, moved, pinnedPlaces, savePanelPrefs, withPins, type PanelPrefs } from './panelPrefs.js';
import { IconButton, Tiles } from './parts.js';

export interface Place { id: string; name: string; icon: ReactNode; /** A line under it in the full list. */ sub?: string; /** Why it cannot take the chat now. */ block?: string; online?: boolean; /** Its folders, one of which a blank chat can start in there. */ folders?: ReadonlyArray<{ id: string; name: string; path: string }> }

/** Every place this chat could run, which of them are pinned, and how to move it there. */
export function usePlaces(session: Session, { prefs, setPrefs, onSandboxSetup, setExecution }: {
  prefs: PanelPrefs; setPrefs: (p: PanelPrefs) => void; onSandboxSetup: () => void; setExecution: (mode: 'unified' | 'worktree' | 'sandbox') => unknown;
}) {
  const computers = useStore((s) => s.computers);
  const catalogs = useStore((s) => s.computerCatalogs);
  const myFolders = useStore((s) => s.settings?.workspaces);
  const fleetPage = useStore((s) => viewEnabled('fleet', s.settings));
  const hereIcon = useStore((s) => s.settings?.machineIcon);
  const away = computerIdOf(session.id);
  const sandbox = getExecutionMode(session) === 'sandbox';
  // A chat that has started stays on its computer; only Sandbox can still be chosen there.
  const movable = canMoveChat(session) && (!computers.length || shownNow('computers', { computers: true }));
  useFleetProfile();
  const chosen = useFleet((f) => !!f.chosen[session.id]);
  const fleetCount = useFleet((f) => Object.values(f.hosts).filter((h) => h.model && !h.paused).length);
  const [cloud, setCloud] = useState<CloudStatus | null>(null);
  useEffect(() => {
    if (!fleetPage || !movable) return;
    let live = true;
    window.nekko.cloudStatus?.().then((s) => { if (live) setCloud(s); }).catch(() => {});
    return () => { live = false; };
  }, [fleetPage, movable]);
  const onFleet = routesThroughFleet(session, fleetPage, chosen);
  // Keep the route visible while a fresh lookup decides whether Fleet can be newly chosen.
  const fleet = onFleet || (fleetPage && movable && fleetGate(cloud, computers) === 'ready');
  const current = onFleet ? FLEET : away ?? (sandbox ? SANDBOX : HERE);
  const [moving, setMoving] = useState<string | null>(null);

  const places: Place[] = [
    { id: HERE, name: thisComputerName(), icon: hereIcon ? <ComputerGlyph icon={hereIcon} className="" /> : <LaptopIcon />, sub: tx('The computer you are on'), folders: away && movable ? myFolders : undefined },
    ...(movable ? computers : computers.filter((c) => c.id === away)).map((c): Place => {
      const block = computerBlock(c) ?? undefined;
      return { id: c.id, name: c.name, icon: <ComputerGlyph icon={c.icon ?? 'desktop'} className="" />, block, sub: block, online: c.state === 'online', folders: movable && c.id !== away ? catalogs[c.id]?.workspaces : undefined };
    }),
    ...(fleet ? [{ id: FLEET, name: tx('Fleet'), icon: <FleetColorIcon />, sub: fleetCount ? tx('Picks a free computer') : tx('No computer in it yet') }] : []),
    ...(away ? [] : [{ id: SANDBOX, name: tx('Sandbox'), icon: <CubeIcon />, sub: tx('A container on this computer') }]),
  ];
  const byId = new Map(places.map((p) => [p.id, p]));
  const pinned = pinnedPlaces(prefs.pins, computers.map((c) => c.id), { fleet, sandbox: !away }).filter((id) => byId.has(id) && (movable || id !== HERE || !away));
  const setPinned = (next: string[]) => {
    const p = { ...prefs, pins: withPins(prefs.pins, pinned, next) };
    setPrefs(p);
    savePanelPrefs(p);
  };

  /** `folderId`: a folder on another computer, where the chat starts again. On the same one Folders changes it in place. */
  const pick = async (id: string, folderId?: string) => {
    if (moving) return;
    if (id === FLEET) {
      if (!fleetCount) { useStore.getState().setView('fleet'); return; }
      useFleet.getState().choose(session.id, true);
      return;
    }
    if (chosen) useFleet.getState().choose(session.id, false);
    if (id === SANDBOX) { onSandboxSetup(); return; }
    if (id === (away ?? HERE)) { if (sandbox) await setExecution(session.gitIsolation === false ? 'unified' : 'worktree'); return; }
    setMoving(id);
    try { await moveBlankChat(session.id, id === HERE ? null : id, folderId); } finally { setMoving(null); }
  };
  const manage = (id: string) => {
    if (id === SANDBOX) onSandboxSetup();
    else if (id === FLEET) useStore.getState().setView('fleet');
    else openSettingsPage('phone');
  };
  return { places, byId, pinned, setPinned, current: moving ?? current, onFleet, fleetCount, movable, busy: !!moving, pick, manage };
}

export type Places = ReturnType<typeof usePlaces>;

/** Move, pin and manage: what a right-click, a hold, or the ⋯ of a place opens. */
function PlaceMenu({ places: p, at, onClose }: { places: Places; at: { id: string; x: number; y: number }; onClose: () => void }) {
  const { id } = at;
  const name = p.byId.get(id)?.name ?? '';
  const i = p.pinned.indexOf(id);
  const act = (f: () => void) => () => { f(); onClose(); };
  return <ContextMenu x={at.x} y={at.y} onClose={onClose}>
    {i > 0 && <ContextAction onClick={act(() => p.setPinned(moved(p.pinned, id, -1)))}>{tx('Move earlier')}</ContextAction>}
    {i >= 0 && i < p.pinned.length - 1 && <ContextAction onClick={act(() => p.setPinned(moved(p.pinned, id, 1)))}>{tx('Move later')}</ContextAction>}
    {id !== HERE && <ContextAction onClick={act(() => p.setPinned(i >= 0 ? p.pinned.filter((x) => x !== id) : [...p.pinned, id]))}>{i >= 0 ? tx('Unpin') : tx('Pin to the panel')}</ContextAction>}
    <ContextAction onClick={act(() => p.manage(id))}>{id === FLEET ? tx('Manage Fleet') : id === SANDBOX ? tx('Sandbox setup') : tx('Manage {name}', { name })}</ContextAction>
  </ContextMenu>;
}

/** The pinned places as tiles. */
export function PlaceTiles({ places: p, disabled }: { places: Places; disabled: boolean }) {
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const drag = useDragOrder(p.setPinned);
  const shown = p.pinned.includes(p.current) ? p.pinned : [...p.pinned, p.current];
  return <>
    <Tiles label={tx('Run on')} layout="grid" value={p.current} onPick={(id) => void p.pick(id)} onPointerDown={drag} onMenu={(id, x, y) => setMenu({ id, x, y })}
      options={shown.flatMap((id) => {
        const place = p.byId.get(id);
        return place ? [{ id, label: place.name, icon: place.icon, title: place.block ?? tx('{name}. Drag to move, right-click for more.', { name: place.name }), disabled: (disabled && id !== SANDBOX && id !== HERE) || (!!place.block && id !== p.current), draggable: p.pinned.includes(id), data: { 'data-run-on-choice': id } }] : [];
      })} />
    {p.onFleet && <p className="cfg-note">{tx('Goes to a free computer that can handle it, or waits in line.')}</p>}
    {menu && <PlaceMenu places={p} at={menu} onClose={() => setMenu(null)} />}
  </>;
}

/** Every place: the pinned ones in their order, then the rest. */
export function PlacesPanel({ places: p, disabled }: { places: Places; disabled: boolean }) {
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const drag = useDragOrder(p.setPinned, 'y');
  // The computer whose folders are listed under it.
  const [inside, setInside] = useState<string | null>(null);
  const rest = p.places.filter((x) => !p.pinned.includes(x.id));
  const row = ({ id, name, icon, sub, block, online, folders }: Place) => {
    const on = p.pinned.includes(id);
    const off = !!block || disabled || p.busy;
    return <React.Fragment key={id}><div className="cfg-row cfg-place" data-drag-id={on ? id : undefined} data-on={p.current === id || undefined} data-place={id}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setMenu({ id, x: e.clientX || r.left + 12, y: e.clientY || r.bottom }); }}>
      <span className="cfg-grip" aria-hidden="true">{on && <GripIcon />}</span>
      <button type="button" className="cfg-hit" aria-pressed={p.current === id} disabled={off} onClick={() => void p.pick(id)}>
        <span className="cfg-ic" data-icon-hover>{icon}</span>
        <span className="cfg-g"><span className="cfg-t">{name}</span>{sub && <span className="cfg-s">{sub}</span>}</span>
        {online && !block && <span className="cfg-dot" title={tx('Online')} />}
      </button>
      {!!folders?.length && <IconButton className={inside === id ? 'is-on' : 'is-quiet'} aria-expanded={inside === id} disabled={off} label={tx('Choose a folder on {name}', { name })} title={tx('Choose a folder')} data-no-drag data-place-folders={id}
        onClick={() => { if (inside !== id) void (id === HERE ? useStore.getState().refreshSettings() : refreshCatalog(id)).catch(() => {}); setInside(inside === id ? null : id); }}><FolderIcon aria-hidden="true" /></IconButton>}
      {id !== HERE && <IconButton className={on ? 'is-on' : 'is-quiet'} aria-pressed={on} label={on ? tx('Unpin {name}', { name }) : tx('Pin {name}', { name })} title={on ? tx('Unpin') : tx('Pin to the panel')} data-no-drag
        onClick={() => p.setPinned(on ? p.pinned.filter((x) => x !== id) : [...p.pinned, id])}><PinIcon aria-hidden="true" /></IconButton>}
      <IconButton className="is-quiet" label={tx('More for {name}', { name })} title={tx('More')} data-no-drag onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ id, x: r.right - 256, y: r.bottom + 4 }); }}><DotsIcon aria-hidden="true" /></IconButton>
    </div>
    {inside === id && folders?.map((f) => <button key={f.id} type="button" className="cfg-row cfg-place-folder" title={f.path} disabled={off} data-place-folder={f.id} onClick={() => void p.pick(id, f.id)}><span className="cfg-g"><span className="cfg-t">{f.name}</span></span></button>)}
    </React.Fragment>;
  };
  return <>
    <p className="cfg-lab">{tx('In the panel')}</p>
    <div onPointerDown={drag} data-places="pinned">{p.pinned.map((id) => row(p.byId.get(id)!))}</div>
    {rest.length > 0 && <><p className="cfg-lab is-gap">{tx('Not pinned')}</p>{rest.map(row)}</>}
    <div className="cfg-foot"><button type="button" className="cfg-b" onClick={() => openSettingsPage('phone')} data-connect-computer><PlusIcon aria-hidden="true" />{tx('Connect a computer')}</button></div>
    {menu && <PlaceMenu places={p} at={menu} onClose={() => setMenu(null)} />}
  </>;
}
