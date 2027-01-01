import { isChatGptSignInRequired } from '../components/providers/chatGptSignIn.js';
import React, { useEffect, useId, useMemo, useState } from 'react';
import type { ModelInfo, ProviderConfig, SubscriptionLimits } from '@nekko-agent/shared';
import { formatModelPriceLabel, isLocalProvider, limitsKeyFor, modelPricing } from '@nekko-agent/shared';
import { useProviderLimitsPortfolio } from '../useLimits.js';
import { useStore } from '../store.js';
import { Group, Row, StatusDot, Toggle } from '../components/primitives/index.js';
import { accountFamilies, accountScopeLine, connectedTwice, identityLine, loginEntries, sharedEmail, useAccountIdentities, type AccountFamily, type AccountIdentity } from '../providerAccounts.js';
import { ProviderMark, providerMarkKind } from '../components/providers/ProviderMark.js';
import type { ProviderSetupKind } from '../components/providers/providerPresets.js';
import { matchesModelQuery } from '../components/agent-console/modelPickerInteractions.js';
import { MODEL_FILTER_THRESHOLD } from './modelListProblem.js';
import { ContextMenu, ContextAction } from '../components/ContextMenu.js';
import { ChevronIcon, StarIcon } from '../icons.js';
import { tx, useTexts } from '../texts.js';

/**
 * The cloud half of the Models page as families: each one (Claude, OpenAI, ...)
 * lists the accounts that come with it, then the models those accounts offer,
 * each naming which accounts have it. One login is one connection: a Claude
 * email with a personal plan and an organization seat reads as that email,
 * with its two accounts under it, each with its own usage and switch. The
 * family's one + Add account adds any other. An account's sign-in and connection
 * controls open under its row.
 * Quiet surfaces: no cards; families are told apart by space and heading
 * size, in a responsive grid of up to three columns (docs/design-system.md).
 */
export function ProviderFamilies({ providers, onAdd, renderDetails }: {
  providers: ProviderConfig[];
  /** Open setup on the kind that adds another account to a family. */
  onAdd: (kind: ProviderSetupKind) => void;
  /** An account's own controls (sign-in, connection, usage), shown when its row is open. */
  renderDetails: (provider: ProviderConfig) => React.ReactNode;
}) {
  useTexts();
  const cloud = useMemo(() => providers.filter((p) => !isLocalProvider(p.kind)), [providers]);
  const families = useMemo(() => accountFamilies(cloud), [cloud]);
  const identities = useAccountIdentities(cloud);
  // Each plan's live usage, so the busiest window reads on its account row.
  const { byToken: limits } = useProviderLimitsPortfolio(cloud, true);
  return (
    <div className="provider-families" data-provider-families>
      {families.map((f) => (
        <FamilySection key={f.id} family={f} identities={identities} limits={limits} onAdd={onAdd} renderDetails={renderDetails} />
      ))}
    </div>
  );
}

/** Which setup adds another account to a family. */
export function addKindFor(family: AccountFamily): ProviderSetupKind {
  if (family.id === 'claude') return 'anthropic';
  if (family.id === 'openai') return family.providers.some((p) => p.kind === 'chatgpt') ? 'chatgpt' : 'openai';
  if (family.id === 'gemini') return 'gemini';
  if (family.id === 'ollama-cloud') return 'ollama-cloud';
  if (family.id === 'openclaw') return 'openclaw';
  if (family.id === 'openrouter') return 'openrouter';
  return 'openai-compat';
}

type Health = 'checking' | 'ok' | 'fail' | 'off';

function FamilySection({ family, identities, limits, onAdd, renderDetails }: {
  family: AccountFamily;
  identities: Record<string, AccountIdentity>;
  limits: Record<string, SubscriptionLimits | undefined>;
  onAdd: (kind: ProviderSetupKind) => void;
  renderDetails: (provider: ProviderConfig) => React.ReactNode;
}) {
  const idOf = (p: ProviderConfig): AccountIdentity => identities[p.id] ?? { name: p.label };
  const entries = loginEntries(family.providers, identities);
  // A login row says its email; the family heading does not repeat it.
  const email = entries.some((e) => e.kind === 'login') ? undefined : sharedEmail(family.providers.map(idOf));
  const several = family.providers.length > 1;
  const [openAccounts, setOpenAccounts] = useState<ReadonlySet<string>>(() => new Set());
  const toggleAccount = (id: string) => setOpenAccounts((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const markKind = providerMarkKind(family.providers[0]);
  const custom = family.id.startsWith('provider:');
  return (
    <section className="min-w-0" aria-label={family.name} data-provider-family={family.id}>
      <div className="mb-2 flex min-w-0 items-center gap-2">
        <ProviderMark kind={markKind} tile label={family.name} />
        <div className="min-w-0">
          <h3 className="truncate text-base font-semibold text-ink">{family.name}</h3>
          <p className="truncate text-xs text-ink-faint" data-family-summary>
            {[accountCount(family), email].filter(Boolean).join(' · ')}
          </p>
        </div>
        {!custom && <button type="button" className="btn btn-ghost ml-auto px-3 text-xs" onClick={() => onAdd(addKindFor(family))} title={tx('Connect another {name} account: an organization seat, another plan, or an API key', { name: family.name })}>
          {tx('+ Add account')}
        </button>}
      </div>
      <Group as="div" label={tx('Accounts')} role="group" className="provider-family-accounts mb-2">
        {entries.map((entry) => {
          const account = (p: ProviderConfig, login?: string) => (
            <AccountRow
              key={p.id}
              provider={p}
              identity={idOf(p)}
              sharedEmail={login ?? email}
              inLogin={!!login}
              twice={connectedTwice(family.providers, p)}
              limits={limits[limitsKeyFor(p) ?? '']}
              open={openAccounts.has(p.id)}
              onToggleOpen={() => toggleAccount(p.id)}
              details={openAccounts.has(p.id) ? renderDetails(p) : null}
            />
          );
          if (entry.kind === 'account') return account(entry.provider);
          return (
            <div key={`login:${entry.email}`} className="min-w-0" data-login={entry.email}>
              <Row
                dense
                leading={<span className="w-2" aria-hidden="true" />}
                title={entry.email}
                titleClassName="font-medium"
                detail={tx('Claude subscription')}
                data-login-row
              />
              {entry.providers.map((p) => account(p, entry.email))}
            </div>
          );
        })}
      </Group>
      <FamilyModels family={family} identities={identities} several={several} />
    </section>
  );
}

/** "2 accounts" or "1 account". */
function accountCount(family: AccountFamily): string {
  const n = family.providers.length;
  return n === 1 ? tx('1 account') : tx('{n} accounts', { n });
}

/** The usage window closest to its limit, as "5 hours 62%", or null when none is reported. */
export function busiestWindow(limits?: SubscriptionLimits): { text: string; tone: 'warning' | 'danger' | null } | null {
  const w = limits?.windows.filter((x) => Number.isFinite(x.usedPercent)).sort((a, b) => b.usedPercent - a.usedPercent)[0];
  if (!w) return null;
  return { text: `${w.label} ${Math.round(w.usedPercent)}%`, tone: w.status === 'rate_limited' ? 'danger' : w.status === 'warning' ? 'warning' : null };
}

function AccountRow({ provider, identity, sharedEmail: loginEmail, inLogin, twice, limits, open, onToggleOpen, details }: {
  provider: ProviderConfig;
  identity: AccountIdentity;
  limits?: SubscriptionLimits;
  /** The login or family email, already shown once above. */
  sharedEmail?: string;
  /** One account of a login: indented under its email, saying which account it is. */
  inLogin?: boolean;
  /** The same login as an account above it. */
  twice?: boolean;
  open: boolean;
  onToggleOpen: () => void;
  details: React.ReactNode;
}) {
  const refreshProviders = useStore((s) => s.refreshProviders);
  const enabled = provider.enabled !== false;
  const [health, setHealth] = useState<Health>(enabled ? 'checking' : 'off');
  const [message, setMessage] = useState<string | undefined>();
  useEffect(() => {
    if (!enabled) { setHealth('off'); return; }
    let live = true;
    setHealth('checking');
    let probe = 0;
    const test = () => {
      const request = ++probe;
      void window.nekko.testProvider(provider.id)
        .then((r) => { if (live && request === probe) { setHealth(r.ok ? 'ok' : 'fail'); setMessage(r.message); } })
        .catch((e) => { if (live && request === probe) { setHealth('fail'); setMessage(String(e)); } });
    };
    test();
    // Reauth on the same account replaces the token without changing its key.
    const off = provider.kind === 'chatgpt' && provider.tokenKey ? window.nekko.onOAuthStatus((status) => {
      if (status.state === 'success' && status.tokenKey === provider.tokenKey) test();
    }) : undefined;
    return () => { live = false; off?.(); };
  }, [provider.id, provider.kind, provider.tokenKey, enabled]);
  const status = !enabled ? { tone: 'neutral' as const, word: tx('Off') }
    : health === 'fail' && isChatGptSignInRequired(provider, message) ? { tone: 'warning' as const, word: tx('Reconnect') }
    : identity.signedOut ? { tone: 'warning' as const, word: tx('Signed out') }
    : health === 'fail' ? { tone: 'danger' as const, word: tx('Offline') }
    : health === 'ok' ? { tone: 'success' as const, word: tx('Connected') }
    : { tone: 'neutral' as const, word: tx('Checking…') };
  const setEnabled = async (next: boolean) => {
    await window.nekko.saveProvider({ ...provider, enabled: next });
    refreshProviders();
  };
  const usage = enabled ? busiestWindow(limits) : null;
  const which = inLogin ? accountScopeLine(identity) : '';
  const words = [which || identity.hint, identity.email && identity.email.toLowerCase() !== loginEmail?.toLowerCase() ? identity.email : ''].filter(Boolean).join(' · ');
  const usageText = usage?.text ?? (enabled && provider.kind === 'claude-code' && identity.plan ? tx('No usage reported yet') : '');
  const detail = twice ? <span className="text-warning-text" data-account-twice>{tx('Same account as above. Open it to remove one.')}</span> : usageText ? <>{words}{words ? ' · ' : ''}<span style={usage?.tone ? { color: `var(--${usage.tone})` } : undefined} data-account-usage>{usageText}</span></> : words;
  return (
    <div className={`min-w-0${inLogin ? ' pl-5' : ''}`} id={`provider-${provider.id}`} data-account-row={provider.id}>
      <Row
        dense
        leading={<StatusDot tone={status.tone} size={8} title={status.word} />}
        title={identity.name}
        detail={detail || undefined}
        meta={<span className="inline-flex items-center gap-2"><span className={status.tone === 'success' ? 'max-sm:hidden' : undefined} style={status.tone === 'danger' || status.tone === 'warning' ? { color: `var(--${status.tone})` } : undefined} title={status.tone === 'danger' ? message : undefined}>{status.word}</span><ChevronIcon className={`h-3.5 w-3.5 transition-transform duration-150 ${open ? 'rotate-90' : ''}`} aria-hidden="true" /></span>}
        onClick={onToggleOpen}
        aria-expanded={open}
        titleClassName={enabled ? '' : 'text-ink-faint'}
        trailing={<span className="flex items-center gap-1 pl-2">
          <Toggle value={enabled} onChange={(v) => void setEnabled(v)} label={enabled ? tx('Turn off {name}', { name: identityLine(identity) }) : tx('Turn on {name}', { name: identityLine(identity) })} title={enabled ? tx('On: listed in model pickers and usable in chats') : tx('Off: never contacted, hidden from model pickers')} />
        </span>}
      />
      {open && <div className="pb-4 pl-8 pr-3 pt-1" data-account-details>{details}</div>}
    </div>
  );
}

interface MergedModel { id: string; name: string; offeredBy: ProviderConfig[]; sample: ModelInfo }

/** Every model the family's accounts offer, once, with the accounts that have it. */
function FamilyModels({ family, identities, several }: { family: AccountFamily; identities: Record<string, AccountIdentity>; several: boolean }) {
  const settings = useStore((s) => s.settings);
  const refreshSettings = useStore((s) => s.refreshSettings);
  const pushToast = useStore((s) => s.pushToast);
  const enabled = family.providers.filter((p) => p.enabled !== false);
  const [lists, setLists] = useState<Record<string, ModelInfo[] | null>>({});
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const modelsId = useId();
  const [menu, setMenu] = useState<{ x: number; y: number; m: MergedModel } | null>(null);
  const key = enabled.map((p) => `${p.id}:${p.tokenKey ?? ''}`).join('|');
  useEffect(() => {
    let live = true;
    for (const p of enabled) {
      void window.nekko.listModels(p.id).then((m) => m, () => null).then((m) => { if (live) setLists((prev) => ({ ...prev, [p.id]: m })); });
    }
    const off = window.nekko.onModelsUpdated?.((e) => {
      const p = enabled.find((x) => x.id === e.providerId);
      if (p) void window.nekko.listModels(p.id).then((m) => { if (live) setLists((prev) => ({ ...prev, [p.id]: m })); }, () => {});
    });
    return () => { live = false; off?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const merged = useMemo(() => {
    const byId = new Map<string, MergedModel>();
    for (const p of enabled) {
      for (const m of lists[p.id] ?? []) {
        const hit = byId.get(m.id);
        if (hit) hit.offeredBy.push(p);
        else byId.set(m.id, { id: m.id, name: m.name, offeredBy: [p], sample: m });
      }
    }
    return [...byId.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lists, key]);
  const loading = enabled.some((p) => lists[p.id] === undefined);
  const filtering = merged.length > MODEL_FILTER_THRESHOLD;
  const shown = merged.filter((m) => !filtering || matchesModelQuery(m.sample, query));
  const favs = new Set(settings?.favoriteModels ?? []);
  const keysOf = (m: MergedModel) => m.offeredBy.map((p) => `${p.id}::${m.id}`);
  // One star pins the model on every account that offers it.
  const toggleStar = async (m: MergedModel) => {
    const keys = keysOf(m);
    const on = keys.some((k) => favs.has(k));
    const next = new Set(favs);
    for (const k of keys) { if (on) next.delete(k); else next.add(k); }
    await window.nekko.updateSettings({ favoriteModels: [...next] });
    refreshSettings();
  };
  const setDefault = (p: ProviderConfig, m: MergedModel) => {
    void window.nekko.updateSettings({ defaultProviderId: p.id, defaultModelId: m.id }).then(() => refreshSettings()).catch((e) => pushToast('error', String(e)));
  };
  const nameOf = (p: ProviderConfig) => identities[p.id]?.name ?? p.label;
  const isDefault = (m: MergedModel) => m.offeredBy.some((p) => settings?.defaultProviderId === p.id && settings?.defaultModelId === m.id);
  if (!enabled.length) return null;
  return (
    <div className="min-w-0" data-family-models>
      <button
        type="button"
        className="quiet-row provider-family-models-toggle"
        aria-expanded={expanded}
        aria-controls={modelsId}
        aria-label={merged.length ? tx('{name} models, {n} available', { name: family.name, n: merged.length }) : tx('{name} models', { name: family.name })}
        onClick={() => { setMenu(null); setExpanded(!expanded); }}
      >
        <ChevronIcon className="h-3.5 w-3.5 shrink-0 text-ink-faint" aria-hidden="true" />
        <span className="quiet-group-label">{tx('Models')}</span>
        {merged.length > 0 && <span className="text-xs text-ink-faint">{merged.length}</span>}
      </button>
      <div id={modelsId} hidden={!expanded}>
        {expanded && <>
          {filtering && <input className="quiet-field mb-2 text-xs" placeholder={tx('Search {name} models', { name: family.name })} aria-label={tx('Search {name} models', { name: family.name })} value={query} onChange={(e) => setQuery(e.target.value)} />}
          {!merged.length && <p className="px-3 py-2 text-xs text-ink-faint">{loading ? tx('Loading models…') : tx('No models reported yet. Open an account above to check its connection.')}</p>}
          {merged.length > 0 && !shown.length && <p className="px-3 py-2 text-xs text-ink-faint">{tx('No models match.')}</p>}
          {menu && <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
            {menu.m.offeredBy.map((p) => <ContextAction key={p.id} onClick={() => { setDefault(p, menu.m); setMenu(null); }}>{menu.m.offeredBy.length > 1 ? tx('Set as default on {name}', { name: nameOf(p) }) : tx('Set as default')}</ContextAction>)}
          </ContextMenu>}
          {/* No overscroll containment: at the list's end the wheel scrolls the page on. */}
          <div className="max-h-96 overflow-y-auto">
            {shown.map((m) => {
              const first = m.offeredBy[0];
              const price = formatModelPriceLabel({ modelId: m.id, auth: first.auth, isLocal: false, pricing: modelPricing(m.sample) });
              const starred = keysOf(m).some((k) => favs.has(k));
              return (
                <div key={m.id} onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, m }); }} data-family-model={m.id}>
                  <Row
                    dense
                    title={m.name}
                    detail={several ? m.offeredBy.map(nameOf).join(' · ') : undefined}
                    meta={isDefault(m) ? <span className="text-accent">{tx('Default')}</span> : price || undefined}
                    trailing={<button
                      type="button"
                      className={`rounded-md p-2 ${starred ? 'text-accent' : 'text-ink-faint opacity-0 hover:text-ink focus-visible:opacity-100 group-hover/row:opacity-100 touch:opacity-100'}`}
                      aria-pressed={starred}
                      aria-label={starred ? tx('Unstar {name}', { name: m.name }) : tx('Star {name}', { name: m.name })}
                      title={starred ? tx('Unstar') : several ? tx('Star (pin to the top of the model picker on every account that offers it)') : tx('Star (pin to the top of the model picker)')}
                      onClick={() => void toggleStar(m)}
                    >
                      <StarIcon className="h-3.5 w-3.5" filled={starred} />
                    </button>}
                  />
                </div>
              );
            })}
          </div>
        </>}
      </div>
    </div>
  );
}
