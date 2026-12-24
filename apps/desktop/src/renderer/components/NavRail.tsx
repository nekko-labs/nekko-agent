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
import { tx, useTexts, msg } from '../texts.js';

/** One row: a destination, a group's head, or a destination under a heading. */
interface Row { key: RailKey; head?: RailGroupId; parent?: RailGroupId; children?: Row[] }

/** Hide `key` from the rail, with Undo. The destination itself stays reachable from the palette. */
export function hideRailItem(key: RailKey, label: string) {
  const views = useStore.getState().settings?.sidebarViews;
  void saveSettings({ sidebarViews: { ...views, [key]: false } });
  useStore.getState().pushToast('info', tx('{label} is hidden. Turn it back on in Settings > Appearance > Sidebar.', { label }), {
    action: { label: tx('Undo'), run: () => void saveSettings({ sidebarViews: { ...useStore.getState().settings?.sidebarViews, [key]: true } }) },
  });
}

/**
 * The left rail: icon-only at rest, it widens over the content on hover to show
 * each label. Code expands in place. Drag (or
 * Alt+Up / Alt+Down) reorders among siblings; right-click hides an item.
 */
export function NavRail({ profilesOn }: { profilesOn: boolean }) {
  useTexts();
  const { view, setView, settings, settingsLoaded } = useStore(useShallow((s) => ({ view: s.view, setView: s.setView, settings: s.settings, settingsLoaded: s.settingsLoaded })));
  // Read so the rail redraws when Fleet comes or goes (viewEnabled reads it).
  useStore((s) => s.hasFleet);
  const t = useT();
  const [dragged, setDragged] = useState<RailKey | null>(null);
  const [dropOn, setDropOn] = useState<RailKey | null>(null);
  const [expanded, setExpanded] = useState<Record<RailGroupId, boolean>>({ code: false });
  const rail = useRef<HTMLDivElement>(null);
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

  const rows: Row[] = tree.map(({ key, children }) => isRailGroup(key)
    ? { key, head: key, children: children?.map((child) => ({ key: child, parent: key })) }
    : { key });
  // Count only visible rows when positioning the shared tile and plugin pages.
  const visible = rows.flatMap((row) => row.head && expanded[row.head] ? [row, ...(row.children ?? [])] : [row]);
  const current: RailKey = view === 'modelserver' ? 'models' : view;
  let activeIndex = visible.findIndex((r) => r.key === current);
  if (activeIndex < 0) activeIndex = visible.findIndex((r) => r.head === railGroupOf(current));
  if (openPage) activeIndex = visible.length + pluginPages.indexOf(openPage);
  const focusItem = (key: RailKey) => rail.current?.querySelector<HTMLElement>(`[data-rail-item="${key}"]`)?.focus();
  const toggle = (head: RailGroupId, focus?: RailKey) => {
    setExpanded((prev) => ({ ...prev, [head]: !prev[head] }));
    if (focus && !expanded[head]) requestAnimationFrame(() => focusItem(focus));
  };

  const reorder = async (from: RailKey, to: RailKey) => {
    const previous = settings;
    const nextOrder = moveNav(order, from, to);
    useStore.setState({ settings: { ...settings!, navOrder: nextOrder } });
    try { useStore.setState({ settings: await window.nekko.updateSettings({ navOrder: nextOrder, navOrderVersion: NAV_ORDER_VERSION }) }); }
    catch (e) { useStore.setState({ settings: previous }); useStore.getState().pushToast('error', (e as Error).message); }
  };
  // Siblings only: a top-level item moves among top-level items, a group's member within its group.
  const siblings = (a: Row | undefined, b: Row | undefined) => !!a && !!b && a.parent === b.parent;
  const rowOf = (key: RailKey | null) => visible.find((r) => r.key === key);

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

  const renderRow = (row: Row) => {
    const active = visible[activeIndex]?.key === row.key;
    const { key, head, parent } = row;
    const { labelKey, Icon } = railItem(key);
    const label = t(labelKey);
    return (
      <button
        key={key}
        type="button"
        className={`nav-item${active ? ' active' : ''}${head ? ' rail-group-head' : parent ? ' rail-child' : ''}`}
        aria-label={label}
        aria-expanded={head ? expanded[head] : undefined}
        aria-controls={head ? `rail-${head}` : undefined}
        aria-current={active && !head ? 'page' : undefined}
        data-rail-item={key}
        draggable={settingsLoaded}
        title={head ? `${label}. Right-click to hide.` : `${label}. Drag to reorder, or use Alt+Up / Alt+Down. Right-click to hide.`}
        style={{ ...({ '--n': visible.indexOf(row) } as React.CSSProperties), ...(dropOn === key ? { boxShadow: 'inset 0 2px var(--accent)' } : dragged === key ? { opacity: 0.5 } : {}) }}
        onDragStart={(e) => { e.dataTransfer.setData('text/plain', key); e.dataTransfer.effectAllowed = 'move'; setDragged(key); }}
        onDragOver={(e) => { if (dragged && siblings(rowOf(dragged), row)) { e.preventDefault(); setDropOn(key); } }}
        onDrop={(e) => { e.preventDefault(); if (dragged && siblings(rowOf(dragged), row)) void reorder(dragged, key); setDragged(null); setDropOn(null); }}
        onDragEnd={() => { setDragged(null); setDropOn(null); }}
        onKeyDown={(e) => {
          const group = parent ?? head;
          if (e.key === 'Escape' && group && expanded[group] && !menu) {
            e.stopPropagation();
            focusItem(group);
            toggle(group);
            return;
          }
          if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
          e.preventDefault();
          const peers = visible.filter((r) => r.parent === parent);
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
          if (head) toggle(head, e.detail === 0 ? row.children?.[0].key : undefined);
          else setView(key as View);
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
        data-open={menu ? '' : undefined}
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
            {rows.map((row) => {
              const { head } = row;
              if (!head) return renderRow(row);
              return (
                <div key={head} className="shrink-0">
                  {renderRow(row)}
                  <div id={`rail-${head}`} className="rail-children" inert={!expanded[head]} role="group" aria-label={t(railItem(head).labelKey)}>
                    <div>{row.children?.map(renderRow)}</div>
                  </div>
                </div>
              );
            })}
            {pluginPages.map((p, k) => (
              <button
                key={p.id}
                type="button"
                className={`nav-item${openPage?.id === p.id ? ' active' : ''}`}
                aria-label={`${p.label}, from ${p.from?.name ?? p.from?.plugin}`}
                aria-current={openPage?.id === p.id ? 'page' : undefined}
                title={`${p.label}, from ${p.from?.name ?? p.from?.plugin}`}
                style={{ '--n': visible.length + k } as React.CSSProperties}
                onClick={() => useStore.getState().setPluginPage(p.id)}
                data-plugin-page={p.id}
              >
                <span className="grid h-10 w-10 shrink-0 place-items-center"><CubeIcon /></span>
                <span className="rail-label text-sm font-medium">{p.label}</span>
              </button>
            ))}
          </div>
          {/* Not a destination: it opens the Send feedback sheet over the current view,
              so a divider sets it apart below the last destination. */}
          <div className="rail-divider" aria-hidden="true" />
          {profilesOn && <ErrorBoundary label={msg('Profiles')}><ProfileSwitcher label={(name) => `Profile: ${name}. Switch or edit profiles`} /></ErrorBoundary>}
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
              {isRailGroup(menu.key) ? tx('Hide {name} and what is in it', { name: t(menuItem.labelKey) }) : tx('Hide {name}', { name: t(menuItem.labelKey) })}
            </ContextAction>
          )}
          <ContextAction onClick={() => { setMenu(null); openSettingsGroup('sidebar'); }}>{tx('Choose what the sidebar shows…')}</ContextAction>
        </ContextMenu>
      )}
    </nav>
  );
}
