import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronIcon } from '../icons.js';
import { PanelTitle } from './SettingsSection.js';
import { goToSettingsPanel, keepInPlace, leaveSettingsPanel, useSettingsPanels } from './settingsPanels.js';
import { tx } from '../texts.js';

/** True while Settings is being searched: every panel shows what it holds. */
export const SearchingSettings = createContext(false);

/** The Settings page the panels inside are on. One panel of a page is open at a time. */
export const SettingsPageId = createContext('');

/** Set on a hub page (Account, Look and layout): its own name, for the way back from a nested page. */
const HubName = createContext<string | null>(null);

/** Pages a hub page cannot show now (Privacy and data, signed out). One left open counts as closed. */
const Unavailable = createContext<readonly string[]>([]);
const NONE: readonly string[] = [];

interface SubHead { title: string; back: () => void }
/** Set inside a nested page: how a page below it takes over the head. */
const SubPageHead = createContext<((head: SubHead | null) => void) | null>(null);

/**
 * One level further in: a page a nested page opens in its own place (Storage's
 * idle worktrees, Sync's recovery key). The nested page's head then names it and
 * leads back to `from`. Keep what it covers mounted and hidden, so the button
 * that opened it gets the focus back. `shown={false}` keeps its work going out
 * of sight.
 */
export function SettingsSubPage({ title, from, onBack, shown = true, children }: { title: string; from: string; onBack: () => void; shown?: boolean; children: React.ReactNode }) {
  const setHead = useContext(SubPageHead);
  const root = useRef<HTMLDivElement>(null);
  const back = useRef(onBack);
  useLayoutEffect(() => { back.current = onBack; });
  useLayoutEffect(() => {
    if (!shown || !setHead) return;
    setHead({ title, back: () => back.current() });
    return () => setHead(null);
  }, [shown, setHead, title]);
  useLayoutEffect(() => {
    if (!shown) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const scroller = root.current?.closest<HTMLElement>('.settings-content');
    const top = scroller?.scrollTop ?? 0;
    const frame = requestAnimationFrame(() => {
      if (scroller) scroller.scrollTop = 0;
      // Something inside may want the focus more (the first group of a key).
      if (!root.current?.contains(document.activeElement)) (root.current?.closest('[data-settings-panel]') ?? root.current)?.querySelector<HTMLElement>('[data-settings-back]')?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(frame);
      requestAnimationFrame(() => {
        // Left for another page altogether: nothing to return to here.
        if (!opener?.isConnected || !opener.getClientRects().length) return;
        if (scroller) scroller.scrollTop = top;
        opener.focus({ preventScroll: true });
      });
    };
  }, [shown]);
  return (
    <div ref={root} className={shown ? 'settings-sub' : undefined} hidden={!shown} data-settings-sub>
      {!setHead && shown && <Head back={from} title={title} onBack={onBack} />}
      <PanelTitle.Provider value={title}>{children}</PanelTitle.Provider>
    </div>
  );
}

function Head({ back, title, onBack }: { back: string; title: string; onBack: () => void }) {
  return (
    <div className="settings-nested-head">
      <button type="button" className="btn btn-ghost" aria-label={tx('Back to {page}', { page: back })} onClick={onBack} data-settings-back><span aria-hidden="true">←</span>{back}</button>
      <h3 className="settings-group-title">{title}</h3>
    </div>
  );
}

/**
 * A page whose panels are pages of their own (decision 0210): it shows its
 * overview and a list, and a panel opens in its place with a way back. The
 * panels keep their ids, so links and search reach them as on any other page.
 */
export function SettingsHub({ name, unavailable = NONE, children }: { name: string; unavailable?: readonly string[]; children: React.ReactNode }) {
  const page = useContext(SettingsPageId);
  const nested = useSettingsPanels((s) => !!s[page] && !unavailable.includes(s[page]));
  // Coming back slides in from the other side; the first look at the page does not move.
  const [been, setBeen] = useState(false);
  useEffect(() => { if (nested) setBeen(true); }, [nested]);
  return <HubName.Provider value={name}><Unavailable.Provider value={unavailable}><div className="settings-hub" data-hub-back={(been && !nested) || undefined}>{children}</div></Unavailable.Provider></HubName.Provider>;
}

/** What a hub page shows besides its list: gone while one of its pages is open. */
export function SettingsHubHome({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  const page = useContext(SettingsPageId);
  const searching = useContext(SearchingSettings);
  const unavailable = useContext(Unavailable);
  const nested = useSettingsPanels((s) => !!s[page] && !unavailable.includes(s[page]));
  return <div className={`settings-hub-home ${className}`} hidden={nested && !searching}>{children}</div>;
}

/** Whether a panel is open by choice (a search opening them all does not count). */
export function useSettingsPanelOpen(id: string, byDefault = false): boolean {
  const page = useContext(SettingsPageId);
  return useSettingsPanels((s) => (s[page] === undefined ? byDefault : s[page] === id));
}

/**
 * A part of a Settings page that folds (decision 0196): its icon, its name, its
 * state in a word or two, and a chevron. Opening one closes the page's other one.
 * `settings-<id>` is its anchor.
 */
export function SettingsPanel({ id, title, line, attention = false, Icon, openByDefault = false, row = true, children }: {
  id: string; title: string; line?: string; attention?: boolean; Icon: (p: { className?: string }) => React.JSX.Element;
  openByDefault?: boolean;
  /** On a hub page: whether the list has a row for it. A tile opens it otherwise. */
  row?: boolean;
  children: React.ReactNode;
}) {
  const page = useContext(SettingsPageId);
  const hub = useContext(HubName);
  const shown = useSettingsPanelOpen(id, openByDefault);
  const searching = useContext(SearchingSettings);
  const unavailable = useContext(Unavailable);
  const other = useSettingsPanels((s) => !!s[page] && s[page] !== id && !unavailable.includes(s[page]));
  const open = searching || shown;
  const [sub, setSub] = useState<SubHead | null>(null);
  const setHead = useCallback((head: SubHead | null) => setSub(head), []);
  if (hub !== null && !searching) {
    return (
      <section id={`settings-${id}`} className={shown ? 'settings-nested' : undefined} data-settings-panel={id} data-nested={shown || undefined} hidden={!shown && (other || !row)}>
        {shown ? (
          sub ? <Head back={title} title={sub.title} onBack={sub.back} /> : <Head back={hub} title={title} onBack={() => leaveSettingsPanel(page)} />
        ) : (
          <button type="button" className="settings-go" onClick={() => goToSettingsPanel(id, page)} data-settings-open={id}>
            <span className="font-medium">{title}</span>
            {line && <span className={`ml-auto min-w-0 truncate text-xs ${attention ? 'text-warning-text' : 'text-ink-faint'}`}>{line}</span>}
            <ChevronIcon className={`settings-fold-chevron ${line ? '' : 'ml-auto'}`} />
          </button>
        )}
        <div id={`settings-${id}-body`} hidden={!shown}><SubPageHead.Provider value={setHead}><PanelTitle.Provider value={title}>{children}</PanelTitle.Provider></SubPageHead.Provider></div>
      </section>
    );
  }
  return (
    <section id={`settings-${id}`} className="settings-fold" data-settings-panel={id}>
      <h3>
        <button type="button" aria-expanded={open} aria-controls={`settings-${id}-body`} onClick={(e) => keepInPlace(e.currentTarget, () => useSettingsPanels.setState({ [page]: shown ? null : id }))}>
          <Icon className="h-4 w-4 shrink-0 text-ink-soft" />
          <span className="font-semibold">{title}</span>
          {line && <span className={`ml-auto min-w-0 truncate text-xs font-normal ${attention ? 'text-warning-text' : 'text-ink-faint'}`}>{line}</span>}
          <ChevronIcon className={`settings-fold-chevron ${line ? '' : 'ml-auto'}`} />
        </button>
      </h3>
      {/* Always mounted, only hidden: links and search find what is inside. */}
      <div id={`settings-${id}-body`} className="settings-fold-body" hidden={!open}><PanelTitle.Provider value={title}>{children}</PanelTitle.Provider></div>
    </section>
  );
}
