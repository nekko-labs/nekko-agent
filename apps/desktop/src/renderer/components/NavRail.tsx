import React, { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  LOCKED_RAIL, NAV_ORDER_VERSION, isRailGroup, moveNav, navOrder, placeRailGroups, railGroupOf, railItemVisible, railTree,
  rememberRail, rememberedRail, upgradeNavOrder, type RailGroupId,
} from '../nav-order.js';
import { RAIL_KEYS, railItem, type RailKey } from '../railItems.js';
import { useStore, viewEnabled, type View } from '../store.js';
import { useT } from '../i18n.js';
import { hasAppChrome } from '../chrome.js';
import { openSettingsGroup, saveSettings } from '../settingsIndex.js';
import { BrandMark } from './BrandMark.js';
import { RailBackdrop } from './RailBackdrop.js';
import { ContextAction, ContextMenu } from './ContextMenu.js';
import { ErrorBoundary } from './ErrorBoundary.js';
import { FeedbackIcon, ChevronIcon, CubeIcon } from '../icons.js';
import { usePluginSlot } from '../mods/PluginSlot.js';
import { openFeedback } from './FeedbackSheet.js';
import { ProfileSwitcher } from './profiles/ProfileSwitcher.js';

/** One row: a destination, a group's head, or a destination in a group's sub-panel. */
interface Row { key: RailKey; head?: RailGroupId; parent?: RailGroupId }

/** How long the pointer may be off the rail before its sub-panel slides away. */
const SUB_LEAVE_MS = 250;

/** Hide `key` from the rail, with Undo. The destination itself stays reachable from the palette. */
export function hideRailItem(key: RailKey, label: string) {
  const views = useStore.getState().settings?.sidebarViews;
  void saveSettings({ sidebarViews: { ...views, [key]: false } });
  useStore.getState().pushToast('info', `${label} is hidden. Turn it back on in Settings > Appearance > Sidebar.`, {
    action: { label: 'Undo', run: () => void saveSettings({ sidebarViews: { ...useStore.getState().settings?.sidebarViews, [key]: true } }) },
  });
}

/**
 * The left rail: icon-only at rest, it widens over the content on hover to show
 * each label. Code and Extras slide out a sub-panel beside it. Drag (or
 * Alt+Up / Alt+Down) reorders among siblings; right-click hides an item.
 */
export function NavRail({ profilesOn }: { profilesOn: boolean }) {
  const { view, setView, settings, settingsLoaded } = useStore(useShallow((s) => ({ view: s.view, setView: s.setView, settings: s.settings, settingsLoaded: s.settingsLoaded })));
  const t = useT();
  const [dragged, setDragged] = useState<RailKey | null>(null);
  const [dropOn, setDropOn] = useState<RailKey | null>(null);
  // The group stays set while its sub-panel slides away, so the rows leave with it.
  const [sub, setSub] = useState<{ group: RailGroupId; open: boolean }>({ group: 'code', open: false });
  const rail = useRef<HTMLDivElement>(null);
  const leaving = useRef<number | undefined>(undefined);
  const [menu, setMenu] = useState<{ x: number; y: number; key: RailKey } | null>(null);

  const order = navOrder(RAIL_KEYS, settings?.navOrder);
  // Until settings arrive the rail is drawn as it last showed, so the frame paints at once and does not reshuffle.
  const [before] = useState(() => rememberedRail(RAIL_KEYS));
  const early = !settingsLoaded && before ? before : null;
  // A rail remembered before the groups existed has no group in it: draw them where they now go.
  const earlyHasGroups = !!early?.some(isRailGroup);
  const shown = (k: RailKey) => early
    ? early.includes(k) || (isRailGroup(k) && !earlyHasGroups)
    : (isRailGroup(k) || viewEnabled(k as View, settings)) && railItemVisible(k, settings?.sidebarViews);
  const tree = railTree(early ? (earlyHasGroups ? navOrder(RAIL_KEYS, early) : placeRailGroups(navOrder(RAIL_KEYS, early))) : order, shown);
  const railKey = tree.flatMap((n) => [n.key, ...(n.children ?? [])]).join(',');
  useEffect(() => { if (settingsLoaded) rememberRail(railKey.split(',')); }, [settingsLoaded, railKey]);

  // Plugin pages (#4336): panels placed in `main` follow the app's own rows.
  const pluginPage = useStore((s) => s.pluginPage);
  const pluginPages = usePluginSlot('main');
  const openPage = pluginPages.find((p) => p.id === pluginPage) ?? null;

  const rows: Row[] = tree.map((n) => (n.children ? { key: n.key, head: n.key as RailGroupId } : { key: n.key }));
  const groups = tree.flatMap((n, at) => (n.children ? [{ id: n.key as RailGroupId, at, rows: n.children.map((key): Row => ({ key, parent: n.key as RailGroupId })) }] : []));
  const allRows = [...rows, ...groups.flatMap((g) => g.rows)];
  const current: RailKey = view === 'modelserver' ? 'models' : view;
  let activeIndex = rows.findIndex((r) => r.key === current && !r.head);
  // A destination in a sub-panel lights its group's head.
  if (activeIndex < 0) activeIndex = rows.findIndex((r) => r.head && r.head === railGroupOf(current));
  if (openPage) activeIndex = rows.length + pluginPages.indexOf(openPage);

  // Hiding the last row of a group takes its sub-panel with it.
  const openGroup = sub.open && groups.some((g) => g.id === sub.group) ? sub.group : null;
  const closeSub = () => setSub((s) => (s.open ? { ...s, open: false } : s));
  const focusItem = (key: RailKey) => rail.current?.querySelector<HTMLElement>(`[data-rail-item="${key}"]`)?.focus();
  const toggle = (g: RailGroupId, fromKeyboard: boolean) => {
    const opening = openGroup !== g;
    setSub({ group: g, open: opening });
    // After the render that lifts `inert`.
    if (opening && fromKeyboard) requestAnimationFrame(() => focusItem(groups.find((x) => x.id === g)!.rows[0].key));
  };
  const stay = () => window.clearTimeout(leaving.current);
  const leave = () => { stay(); leaving.current = window.setTimeout(closeSub, SUB_LEAVE_MS); };
  useEffect(() => stay, []);
  // A press anywhere else closes it (touch has no leave), and so does Escape.
  useEffect(() => {
    if (!openGroup || menu) return;
    const press = (e: PointerEvent) => { if (!rail.current?.contains(e.target as Node)) closeSub(); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (rail.current?.querySelector('.rail-sub')?.contains(document.activeElement)) focusItem(openGroup);
      closeSub();
    };
    document.addEventListener('pointerdown', press);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', press); document.removeEventListener('keydown', key); };
  }, [openGroup, menu]);
  // The right-click menu sits outside the rail: once it closes, the pointer may be gone.
  useEffect(() => { if (!menu && !rail.current?.matches(':hover, :has(:focus-visible)')) leave(); }, [menu]);

  const reorder = async (from: RailKey, to: RailKey) => {
    const previous = settings;
    const nextOrder = moveNav(order, from, to);
    useStore.setState({ settings: { ...settings!, navOrder: nextOrder } });
    try { useStore.setState({ settings: await window.nekko.updateSettings({ navOrder: nextOrder, navOrderVersion: NAV_ORDER_VERSION }) }); }
    catch (e) { useStore.setState({ settings: previous }); useStore.getState().pushToast('error', (e as Error).message); }
  };
  // Siblings only: a top-level item moves among top-level items, a group's member within its group.
  const siblings = (a: Row | undefined, b: Row | undefined) => !!a && !!b && a.parent === b.parent;
  const rowOf = (key: RailKey | null) => allRows.find((r) => r.key === key);

  // A rail order saved before a default placement changed gets that placement once, then is left to the person.
  const savedOrder = settings?.navOrder;
  const savedVersion = settings?.navOrderVersion;
  useEffect(() => {
    if (!settingsLoaded || !savedOrder || (savedVersion ?? 1) >= NAV_ORDER_VERSION) return;
    const placed = upgradeNavOrder(navOrder(RAIL_KEYS, savedOrder), savedVersion ?? 1);
    void window.nekko.updateSettings({ navOrder: placed, navOrderVersion: NAV_ORDER_VERSION })
      .then((next) => useStore.setState({ settings: next }))
      .catch(() => { /* the next launch tries again */ });
  }, [settingsLoaded, savedOrder, savedVersion]);

  const renderRow = (row: Row, i: number, active: boolean) => {
    const { key, head, parent } = row;
    const { labelKey, Icon } = railItem(key);
    const label = t(labelKey);
    return (
      <button
        key={key}
        type="button"
        className={`nav-item${active ? ' active' : ''}${head ? ' rail-group-head' : ''}`}
        aria-label={label}
        aria-expanded={head ? openGroup === head : undefined}
        aria-current={active && !head ? 'page' : undefined}
        data-rail-item={key}
        draggable={settingsLoaded}
        title={head ? `${label}. Right-click to hide.` : `${label}. Drag to reorder, or use Alt+Up / Alt+Down. Right-click to hide.`}
        style={{ ...({ '--n': i } as React.CSSProperties), ...(dropOn === key ? { boxShadow: 'inset 0 2px var(--accent)' } : dragged === key ? { opacity: 0.5 } : {}) }}
        onDragStart={(e) => { e.dataTransfer.setData('text/plain', key); e.dataTransfer.effectAllowed = 'move'; setDragged(key); }}
        onDragOver={(e) => { if (dragged && siblings(rowOf(dragged), row)) { e.preventDefault(); setDropOn(key); } }}
        onDrop={(e) => { e.preventDefault(); if (dragged && siblings(rowOf(dragged), row)) void reorder(dragged, key); setDragged(null); setDropOn(null); }}
        onDragEnd={() => { setDragged(null); setDropOn(null); }}
        onKeyDown={(e) => {
          if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
          e.preventDefault();
          const peers = allRows.filter((r) => r.parent === parent);
          const target = peers[peers.findIndex((r) => r.key === key) + (e.key === 'ArrowUp' ? -1 : 1)];
          if (target) void reorder(key, target.key);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          // From the keyboard (Shift+F10, the menu key) there is no pointer: open beside the row.
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ x: e.clientX || r.right, y: e.clientY || r.top, key });
        }}
        onClick={(e) => {
          const fromKeyboard = e.detail === 0;
          if (head) { toggle(head, fromKeyboard); return; }
          // The row is about to go inert: leave the keyboard on its head.
          if (parent && fromKeyboard) focusItem(parent);
          closeSub();
          setView(key as View);
        }}
      >
        <span className="grid h-10 w-10 shrink-0 place-items-center"><Icon /></span>
        <span className="rail-label flex min-w-0 flex-1 items-center gap-2 text-sm font-medium">
          {label}
          {head && <ChevronIcon className="rail-chevron ml-auto" />}
        </span>
      </button>
    );
  };

  const menuItem = menu ? railItem(menu.key) : null;
  return (
    <nav className="pointer-events-none relative z-40 hidden w-[52px] shrink-0 md:block">
      <div
        ref={rail}
        className="rail absolute inset-y-0 left-0 flex flex-col py-4"
        data-open={menu || openGroup ? '' : undefined}
        onMouseEnter={stay}
        onMouseLeave={() => { if (!menu) leave(); }}
        onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) closeSub(); }}
      >
        <div className="rail-space-before" aria-hidden="true" />
        <div className="rail-group">
          <RailBackdrop />
          <div className="rail-destinations">
            {/* One tile slides to the active row. Where the brand row heads the
                list (no title bar), it starts below that 36px row and its 12px margin. */}
            <span
              className="rail-indicator"
              aria-hidden="true"
              style={{ '--i': Math.max(0, activeIndex), '--rail-head': hasAppChrome ? undefined : 'calc(48px + var(--rail-gap))', opacity: activeIndex < 0 ? 0 : 1 } as React.CSSProperties}
            />
            {/* The brand mark heads the rail. The wordmark joins it only where
                there is no title bar to carry it (web and phone builds), so the
                name is never shown twice. */}
            {!hasAppChrome && <div className="mb-3 flex h-9 items-center gap-2 px-2">
              <span className="grid h-8 w-8 shrink-0 place-items-center text-ink"><BrandMark size={24} title="Nekko Agent" /></span>
              <span className="rail-label text-base font-semibold tracking-tight">Nekko Agent</span>
            </div>}
            {rows.map((row, i) => renderRow(row, i, i === activeIndex))}
            {pluginPages.map((p, k) => (
              <button
                key={p.id}
                type="button"
                className={`nav-item${openPage?.id === p.id ? ' active' : ''}`}
                aria-label={`${p.label}, from ${p.from?.name ?? p.from?.plugin}`}
                aria-current={openPage?.id === p.id ? 'page' : undefined}
                title={`${p.label}, from ${p.from?.name ?? p.from?.plugin}`}
                style={{ '--n': rows.length + k } as React.CSSProperties}
                onClick={() => useStore.getState().setPluginPage(p.id)}
                data-plugin-page={p.id}
              >
                <span className="grid h-10 w-10 shrink-0 place-items-center"><CubeIcon /></span>
                <span className="rail-label text-sm font-medium">{p.label}</span>
              </button>
            ))}
          </div>
          {/* Always mounted, so it slides both ways and can turn round midway. */}
          <div className="rail-sub" data-open={openGroup ? '' : undefined} style={{ '--rail-head': hasAppChrome ? undefined : 'calc(48px + var(--rail-gap))' } as React.CSSProperties}>
            <div className="rail-sub-panel" inert={!openGroup}>
              {groups.map((g) => (
                <div
                  key={g.id}
                  role="group"
                  aria-label={t(railItem(g.id).labelKey)}
                  className="rail-sub-list"
                  data-rail-sub={g.id}
                  data-shown={g.id === sub.group ? '' : undefined}
                  inert={g.id !== sub.group}
                  style={{ '--at': g.at } as React.CSSProperties}
                >
                  {g.rows.map((row, i) => renderRow(row, i, !openPage && row.key === current))}
                </div>
              ))}
            </div>
          </div>
          {/* Not a destination: it opens the Send feedback sheet over the current view,
              so a divider sets it apart below the last destination. */}
          <div className="rail-divider" aria-hidden="true" />
          {profilesOn && <ErrorBoundary label="Profiles"><ProfileSwitcher label={(name) => `Profile: ${name}. Switch or edit profiles`} /></ErrorBoundary>}
          <button className="nav-item rail-feedback" aria-label={t('nav.feedback')} title={t('nav.feedback')} onClick={() => openFeedback('rail')} data-testid="rail-feedback">
            <span className="grid h-10 w-10 shrink-0 place-items-center text-ink-faint"><FeedbackIcon className="h-[18px] w-[18px]" /></span>
            <span className="rail-label text-sm font-medium">{t('nav.feedback')}</span>
          </button>
        </div>
        <div className="rail-space-after" aria-hidden="true" />
      </div>
      {menu && menuItem && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          {!LOCKED_RAIL.includes(menu.key) && (
            <ContextAction onClick={() => { hideRailItem(menu.key, t(menuItem.labelKey)); setMenu(null); }}>
              Hide {t(menuItem.labelKey)}{isRailGroup(menu.key) ? ' and what is in it' : ''}
            </ContextAction>
          )}
          <ContextAction onClick={() => { setMenu(null); openSettingsGroup('sidebar'); }}>Choose what the sidebar shows…</ContextAction>
        </ContextMenu>
      )}
    </nav>
  );
}
