import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AccountChoice, ConnectorAccount, ConnectorKind } from '@nekko-agent/shared';
import { ConnectorIcon } from '../connectorIcons.js';
import { SearchIcon } from '../icons.js';
import { StatusDot } from './primitives/index.js';
import { QuietTabs } from './primitives/index.js';
import { Foot, PickRow } from './ConnectorAccountParts.js';
import { KeySteps, type SetupStage, firstStage, useConnectorSetup } from './ConnectorGrid.js';
import {
  SELECTION_KEY, THING, jiraSelection, kindLabel, selectedIds, selectionSummary, selectionToSave,
} from '../connectorAccounts.js';

type Setup = ReturnType<typeof useConnectorSetup>;

/** What one product's tab holds: what loaded, and what is ticked. */
interface Tab {
  status: 'loading' | 'ready' | 'error';
  items: AccountChoice[];
  ticked: Set<string>;
  /** Drive and OneDrive: everything, or only some folders. */
  scope: 'all' | 'some';
  /** Jira: the projects of each site, loaded when a site opens or is ticked. */
  projects: Record<string, AccountChoice[]>;
  open: Set<string>;
  message?: string;
}

/** Products where the person picks all or some, then ticks, rather than starting from everything ticked. */
const SCOPED: ReadonlySet<ConnectorKind> = new Set(['gdrive', 'onedrive']);
/** Products whose list gets a find field. */
const SEARCHABLE: ReadonlySet<ConnectorKind> = new Set(['gdrive', 'onedrive', 'trello']);

const blank = (): Tab => ({ status: 'loading', items: [], ticked: new Set(), scope: 'all', projects: {}, open: new Set() });

/**
 * Step four, and the Choose button on an opened account: one tab per product,
 * and inside it what the product can read (calendars, folders, Jira sites then
 * projects, teams, boards, servers). Everything starts ticked; Skip keeps it.
 * Continue saves each opened tab through `updateConnectorAccount`, where an
 * empty selection means everything.
 */
export function ConnectorAccountChoices({
  account, products, setup, onFinish, onBack,
}: {
  account: ConnectorAccount;
  /** The products to offer a tab for, in order. */
  products: ConnectorKind[];
  setup?: Setup;
  /** Called with the accounts after saving, or with nothing when skipped. */
  onFinish: (accounts?: ConnectorAccount[]) => void;
  /** Present when this was opened from the account's own panel. */
  onBack?: () => void;
}) {
  const [active, setActive] = useState<ConnectorKind>(products[0]!);
  const [tabs, setTabs] = useState<Partial<Record<ConnectorKind, Tab>>>({});
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const requested = useRef(new Set<ConnectorKind>());

  const patchTab = (kind: ConnectorKind, fn: (t: Tab) => Tab) =>
    setTabs((all) => ({ ...all, [kind]: fn(all[kind] ?? blank()) }));

  const load = (kind: ConnectorKind) => {
    patchTab(kind, (t) => ({ ...t, status: 'loading', message: undefined }));
    window.nekko.connectorAccountChoices(account.id, kind).then(
      (items) => {
        const chosen = new Set(selectedIds(account, kind));
        const all = chosen.size === 0;
        patchTab(kind, (t) => ({
          ...t,
          status: 'ready',
          items,
          scope: SCOPED.has(kind) && !all ? 'some' : 'all',
          // Everything starts ticked, except a Drive or OneDrive folder list, which is ticked only once "Only these" is on.
          ticked: new Set(all ? (SCOPED.has(kind) ? [] : items.map((i) => i.id)) : items.filter((i) => chosen.has(i.id)).map((i) => i.id)),
        }));
      },
      (e: Error) => patchTab(kind, (t) => ({ ...t, status: 'error', message: e.message || "Couldn't load this list." })),
    );
  };

  useEffect(() => {
    if (requested.current.has(active)) return;
    requested.current.add(active);
    load(active);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const tab = tabs[active] ?? blank();
  const thing = THING[active] ?? ['item', 'items'];
  const jira = active === 'jira';

  const toggle = (id: string, on: boolean) =>
    patchTab(active, (t) => {
      const ticked = new Set(t.ticked);
      if (on) ticked.add(id); else ticked.delete(id);
      return { ...t, ticked };
    });

  const loadProjects = async (site: string): Promise<AccountChoice[]> => {
    const existing = tabs.jira?.projects[site];
    if (existing) return existing;
    const projects = await window.nekko.connectorAccountChoices(account.id, 'jira', site).catch(() => [] as AccountChoice[]);
    const restricted = new Set(account.products.jira?.selection?.projects ?? []);
    patchTab('jira', (t) => {
      const ticked = new Set(t.ticked);
      // A ticked site starts with its projects ticked, or just the ones chosen before.
      if (ticked.has(site)) for (const p of projects) if (restricted.size === 0 || restricted.has(p.id)) ticked.add(p.id);
      return { ...t, projects: { ...t.projects, [site]: projects }, ticked };
    });
    return projects;
  };

  const toggleSite = async (site: AccountChoice, on: boolean) => {
    const projects = await loadProjects(site.id);
    patchTab('jira', (t) => {
      const ticked = new Set(t.ticked);
      if (on) ticked.add(site.id); else ticked.delete(site.id);
      for (const p of projects) { if (on) ticked.add(p.id); else ticked.delete(p.id); }
      return { ...t, ticked };
    });
  };

  const openSite = async (site: AccountChoice) => {
    const isOpen = tab.open.has(site.id);
    patchTab('jira', (t) => {
      const open = new Set(t.open);
      if (isOpen) open.delete(site.id); else open.add(site.id);
      return { ...t, open };
    });
    if (!isOpen) await loadProjects(site.id);
  };

  /** What each tab would save, or null while it is still unopened or cannot save. */
  const planned = useMemo(() => {
    const out: Partial<Record<ConnectorKind, { ids: Record<string, string[]>; valid: boolean }>> = {};
    for (const kind of products) {
      const t = tabs[kind];
      const key = SELECTION_KEY[kind];
      if (!t || t.status !== 'ready' || !key) continue;
      if (kind === 'jira') {
        const siteOn = new Set(t.items.filter((s) => t.ticked.has(s.id)).map((s) => s.id));
        const picked = jiraSelection(t.items, t.projects, siteOn, t.ticked);
        const any = t.items.some((s) => (t.projects[s.id] ? t.projects[s.id]!.some((p) => t.ticked.has(p.id)) : t.ticked.has(s.id)));
        out[kind] = { ids: { sites: picked.sites, projects: picked.projects }, valid: any || t.items.length === 0 };
      } else if (SCOPED.has(kind) && t.scope === 'all') {
        out[kind] = { ids: { [key]: [] }, valid: true };
      } else {
        const ids = selectionToSave(t.ticked, t.items);
        out[kind] = { ids: { [key]: ids }, valid: t.items.length === 0 || t.ticked.size > 0 };
      }
    }
    return out;
  }, [tabs, products]);

  const invalid = products.some((k) => planned[k] && !planned[k]!.valid);

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      let accounts: ConnectorAccount[] | undefined;
      for (const kind of products) {
        const plan = planned[kind];
        if (!plan) continue;
        accounts = await window.nekko.updateConnectorAccount(account.id, { products: { [kind]: { selection: plan.ids } } });
      }
      onFinish(accounts);
    } catch (e) {
      setError((e as Error).message || "Couldn't save that. Try again.");
      setSaving(false);
    }
  };

  /** The hint on each tab: how much of it is chosen. */
  const hint = (kind: ConnectorKind): string => {
    const t = tabs[kind];
    const plan = planned[kind];
    if (kind === 'jira' && t?.status === 'ready') {
      const n = plan?.ids.sites?.length ?? 0;
      return n === 0 ? 'All' : `${n} of ${t.items.length}`;
    }
    if (t?.status === 'ready' && plan) {
      const key = SELECTION_KEY[kind]!;
      const ids = plan.ids[key] ?? [];
      return ids.length === 0 ? 'All' : `${ids.length} of ${t.items.length}`;
    }
    return selectionSummary(kind, selectedIds(account, kind));
  };

  const shown = tab.items.filter((i) => !query.trim() || i.name.toLowerCase().includes(query.trim().toLowerCase()));
  const needsAdmin = active === 'teams' && account.products.teams?.missing === 'needs-admin';

  const body = () => {
    if (tab.status === 'loading') return <p className="px-3 py-2 text-xs text-ink-faint">Loading…</p>;
    if (tab.status === 'error') {
      return (
        <div className="flex items-center gap-2 px-3 py-2">
          <span className="min-w-0 flex-1 text-xs" style={{ color: 'var(--danger-text)' }} role="alert">{tab.message}</span>
          <button className="btn btn-ghost" onClick={() => load(active)}>Try again</button>
        </div>
      );
    }
    if (tab.items.length === 0) return <p className="px-3 py-2 text-xs text-ink-faint">Nothing to choose here, so all of it is read.</p>;

    if (jira) {
      return (
        <>
          {tab.items.map((site) => {
            const projects = tab.projects[site.id];
            const on = projects ? projects.filter((p) => tab.ticked.has(p.id)).length : 0;
            const all = projects ? on === projects.length && on > 0 : tab.ticked.has(site.id);
            const part = projects ? on > 0 && on < projects.length : false;
            const open = tab.open.has(site.id);
            return (
              <div key={site.id}>
                <PickRow
                  type="checkbox" checked={all} partial={part}
                  onChange={(next) => void toggleSite(site, next)}
                  title={site.name}
                  detail={projects ? (all ? `All ${projects.length} projects` : `${on} of ${projects.length} projects`) : site.detail}
                  trailing={(
                    <button
                      type="button" className="btn btn-ghost" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} projects in ${site.name}`}
                      onClick={(e) => { e.preventDefault(); void openSite(site); }}
                    >
                      <span aria-hidden style={{ display: 'inline-block', transition: 'transform var(--dur-med) var(--ease-out)', transform: open ? 'rotate(90deg)' : 'none' }}>›</span>
                    </button>
                  )}
                />
                {open && projects && projects.map((p) => (
                  <PickRow key={p.id} indent type="checkbox" checked={tab.ticked.has(p.id)} onChange={(next) => toggle(p.id, next)} title={p.name} detail={p.detail} />
                ))}
              </div>
            );
          })}
        </>
      );
    }

    const scoped = SCOPED.has(active);
    const list = (
      <>
        {SEARCHABLE.has(active) && (
          <div className="relative my-2">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" />
            <input
              className="quiet-field" style={{ paddingLeft: 32 }} aria-label={`Find a ${thing[0]}`} placeholder={`Find a ${thing[0]}`}
              value={query} onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}
        {!scoped && tab.items.length > 1 && !query && (
          <PickRow
            type="checkbox" title={`All ${thing[1]}`}
            checked={tab.ticked.size === tab.items.length} partial={tab.ticked.size > 0}
            onChange={(next) => patchTab(active, (t) => ({ ...t, ticked: new Set(next ? t.items.map((i) => i.id) : []) }))}
          />
        )}
        {shown.map((c) => (
          <PickRow
            key={c.id} indent={!scoped && tab.items.length > 1 && !query} type="checkbox"
            checked={tab.ticked.has(c.id)} onChange={(next) => toggle(c.id, next)}
            title={c.name} detail={c.detail}
            trailing={active === 'discord' ? <BotState detail={c.detail} /> : undefined}
          />
        ))}
        {shown.length === 0 && <p className="px-3 py-2 text-xs text-ink-faint">No {thing[1]} match.</p>}
      </>
    );
    if (!scoped) return list;
    return (
      <>
        <PickRow type="radio" name={`scope-${active}`} checked={tab.scope === 'all'} onChange={() => patchTab(active, (t) => ({ ...t, scope: 'all' }))}
          title={active === 'gdrive' ? 'All of Drive' : 'All of OneDrive'} detail="Everything this account can open" />
        <PickRow type="radio" name={`scope-${active}`} checked={tab.scope === 'some'} onChange={() => patchTab(active, (t) => ({ ...t, scope: 'some' }))}
          title={`Only these ${thing[1]}`} />
        {tab.scope === 'some' && <div className="ml-5">{list}</div>}
      </>
    );
  };

  return (
    <>
      <h3 className="text-base font-semibold">Choose what Nekko can read</h3>
      <p className="mt-1 text-xs text-ink-faint">Change it any time in Settings › Connectors and tools.</p>
      {products.length > 1 && (
        <QuietTabs
          className="mt-4" label="Products" value={active} onChange={(k) => { setActive(k); setQuery(''); }}
          items={products.map((k) => ({ value: k, label: kindLabel(k), hint: hint(k), icon: <ConnectorIcon kind={k} size={14} /> }))}
        />
      )}
      {products.length === 1 && (
        <p className="mt-4 flex items-center gap-2 text-sm font-medium">
          <ConnectorIcon kind={active} size={16} />{kindLabel(active)}
          <span className="font-normal text-ink-faint">{hint(active)}</span>
        </p>
      )}
      <div className="mt-2 min-h-0 flex-1 overflow-y-auto" data-choices={active}>
        {needsAdmin && (
          <p className="flex items-start gap-2 px-3 py-2 text-xs" role="note">
            <StatusDot tone="warning" size={6} className="mt-1.5" />
            <span>
              <span style={{ color: 'var(--warning-text)' }}>Messages need your admin's approval.</span>{' '}
              <span className="text-ink-faint">Nekko can list teams and channels now.</span>
            </span>
          </p>
        )}
        {body()}
        {active === 'discord' && setup && <DiscordBot setup={setup} />}
      </div>
      {error && <p className="mt-2 text-xs" style={{ color: 'var(--danger-text)' }} role="alert">{error}</p>}
      <Foot
        left={onBack
          ? <button className="btn btn-ghost" onClick={onBack}>Back</button>
          : <button className="btn btn-ghost" onClick={() => onFinish()}>Skip</button>}
        right={(
          <button className="btn btn-primary" disabled={saving || invalid} onClick={() => void save()} title={invalid ? 'Pick at least one, or skip.' : undefined}>
            {saving ? 'Saving…' : 'Continue'}
          </button>
        )}
      />
    </>
  );
}

/** A Discord server's bot: ready, or not yet (reading messages needs a bot in the server). */
function BotState({ detail }: { detail?: string }) {
  if (!detail) return null;
  const ready = /bot is in|ready/i.test(detail);
  return ready ? (
    <span className="flex shrink-0 items-center gap-1 text-xs text-ink-soft"><StatusDot tone="success" size={6} />Ready</span>
  ) : null;
}

/** Discord's bot token, behind a disclosure: the existing key steps, since a sign-in lists servers but reads no messages. */
function DiscordBot({ setup }: { setup: Setup }) {
  const rp = setup.rowProps('discord');
  const stage: SetupStage = rp.stage === 'closed' ? firstStage('discord') : rp.stage;
  const connected = rp.connected;
  return (
    <details className="mt-2 px-3">
      <summary className="cursor-pointer py-2 text-xs text-ink-soft">
        {connected ? 'Bot token saved (your own bot)' : 'Bot: add your own bot token'}
      </summary>
      {connected ? (
        <p className="pb-2 text-xs text-ink-faint">Messages can be read in servers where your bot is.</p>
      ) : (
        <KeySteps
          kind="discord" label="Discord" stage={stage} token={rp.token} fields={rp.fields} busy={rp.busy} indent={0}
          onStage={rp.onStage} onToken={rp.onToken} onField={rp.onField} onConnect={rp.onConnect}
        />
      )}
      {rp.error && <p className="pb-2 text-xs" style={{ color: 'var(--danger-text)' }} role="alert">{rp.error}</p>}
    </details>
  );
}

