import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { pickerPlacement } from './pickerPlacement.js';
import { MODEL_LIST_TIMEOUT_MS, filteredModelGroups, isModelPickerEscape, modelRowLabel, nextFavoriteModels, pickerListsProvider, pickerModels, servesLocalModels, shouldDismissModelPickerPointer, withTimeout } from './modelPickerInteractions.js';
import type { ModelInfo, ProviderConfig } from '@nekko-agent/shared';
import { agentAppPlan, computerIdOf, type LocalModel } from '@nekko-agent/shared';
import {
  AUTO_MODEL_ID, blockLabel, curateProviderModels, claudePlanNote, claudeSpentRunsOnCredits, claudePlanUsageNotice, formatModelPriceLabel,
  limitsKeyFor, modelPricing, resolveClaudeAlias, resolveModelAvailability, shortModelName,
} from '@nekko-agent/shared';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../../store.js';
import { useProviderLimitsPortfolio } from '../../useLimits.js';
import { accountFamilies, identityLine, useAccountIdentities, type AccountFamily, type AccountIdentity } from '../../providerAccounts.js';
import { ProviderUsageMeters } from './ProviderUsageMeters.js';
import { ContextMenu, ContextAction } from '../ContextMenu.js';
import { Group, QuietTabs } from '../primitives/Quiet.js';
import { CheckIcon, CloudIcon, GridIcon, LaptopIcon, StarIcon } from '../../icons.js';
import { LocalModelDetails } from './LocalModelDetails.js';
import { FusionIcon } from '../../gentleface-icons.js';
import type { FusionCatalog } from './FusionColumn.js';
import { managesModels, qualifyChoices, saveComputerChoices, unqualify, useComputerChoices, type ModelChoices } from '../../computerChoices.js';
import { ENGINE_PROVIDER_ID } from '../engine/localModelShortcuts.js';
import { useModelRowActions } from '../engine/ModelRowActions.js';
import { tx, useTexts, msg } from '../../texts.js';

// Search, Effort, padding, a column heading, and room to reach a model row.
const MIN_ANCHORED_PICKER_HEIGHT = 144;

/**
 * Provider + model as one legible control: a chip naming the current model
 * (and, when its family has several, the account) that opens a picker grouped
 * by family. A family with several accounts (a personal Claude plan and an
 * organization seat on the same login, an API key) shows them as tabs; picking
 * one lists that account's models, and on the chat's own family it moves the
 * chat to the same model there in one click. Quiet surfaces: no boxes inside
 * the popover, groups told apart by space and type (docs/design-system.md).
 */
export function ModelPicker({
  providers: allProviders,
  providerId,
  models,
  modelId,
  open,
  onOpenChange,
  needsChoice,
  unavailableModel,
  onProvider,
  onModel,
  expanded = false,
  recent = [],
  readOnly = false,
  allowAuto = true,
  filterProviders,
  placeholder,
  resolvedModelId,
  footer,
  leading,
  fusionActive = false,
  fusionOnly,
  fusionNext,
  fusion,
}: {
  providers: ProviderConfig[];
  providerId: string | null;
  models: ModelInfo[];
  modelId: string | null;
  /** Open state is owned by the pane so the "choose a model" nudges can open it. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** No model picked yet: the chip asks for one instead of reading as a setting. */
  needsChoice?: boolean;
  /** The chat's saved model id when its provider no longer offers it: the chip names it and marks it unavailable. */
  unavailableModel?: string | null;
  onProvider: (id: string) => void;
  onModel: (providerId: string, id: string) => void;
  /** Render the list inline in an empty conversation instead of in a popover. */
  expanded?: boolean;
  recent?: string[];
  /** Allow model selection without changing favorites or default settings. */
  readOnly?: boolean;
  /**
   * Whether this picker may route (a chat can, a workflow step cannot). The
   * Auto row is gone (#4478); this now only decides whether `fusion` shows.
   */
  allowAuto?: boolean;
  /** Only list providers this accepts (a local-only workflow lists local servers). */
  filterProviders?: (p: ProviderConfig) => boolean;
  /** Chip text while no model is chosen (an inherited model), instead of "No model". */
  placeholder?: string;
  /**
   * The specific model id Claude Code reported in its `system/init` for this
   * chat (`session.claudeCodeContext.model`). When the chat was pinned to
   * `opus`/`sonnet`/`haiku`, Claude Code resolves that to the plan's current
   * default, so the chip reads the concrete version.
   */
  resolvedModelId?: string;
  /** Under the list, for what belongs with the model (such as Auto quality). */
  footer?: React.ReactNode;
  /** Drawn inside the chip before the name (the composer's effort bar, which sits under it). */
  leading?: React.ReactNode;
  /** This chat is in Fusion: the chip says Auto and any explicit primary. */
  fusionActive?: boolean;
  /** A Fusion chat that stays on its own provider: the chip reads "Auto · Claude only". */
  fusionOnly?: string;
  /** The model Fusion will send the next message to, when it chooses: the chip names it and its row says so. */
  fusionNext?: { providerId: string; modelId: string; name: string; reason: string };
  /**
   * The Fusion column (#4527), drawn beside Cloud and Local (first in the stack
   * on a narrow window), given every model the picker has listed.
   */
  fusion?: (catalog: FusionCatalog, pending: boolean) => React.ReactNode;
}) {
  useTexts();
  // A provider switched off on the Models page is neither listed nor contacted. Agent apps
  // (OpenCode, Hermes, ...) are not models, so the picker never lists them; a chat already
  // running on one still names it in the chip. The exception is an app that is how a
  // subscription runs (Antigravity CLI for a Google AI plan), listed as Claude Code is.
  // A connected computer's Model Server is another machine's: when this machine
  // runs its own Model Server, the picker lists the local one and hides the
  // other machine's models (the daemon records which id is this machine's).
  // Keep the catalog effect stable when its own responses update the picker.
  const providers = useMemo(() => {
    const listed = allProviders.filter((p) => (p.kind !== 'acp-agent' || !!agentAppPlan(p)) && p.enabled !== false && (!filterProviders || filterProviders(p)));
    const hasLocal = listed.some((p) => p.computerId === undefined && servesLocalModels(p));
    return listed.filter((p) => pickerListsProvider(p, hasLocal));
  }, [allProviders, filterProviders]);
  const [menu, setMenu] = useState<{x: number; y: number; pid: string; mid: string} | null>(null);
  // Only what the picker shows: the whole settings object is replaced on every save.
  const localSettings = useStore(useShallow((s) => s.settings && { favoriteModels: s.settings.favoriteModels, defaultProviderId: s.settings.defaultProviderId, defaultModelId: s.settings.defaultModelId }));
  const refreshSettings = useStore((s) => s.refreshSettings);
  // A chat on another computer lists only that computer's providers. On this same account, the
  // stars and the default are that computer's own, not this one's.
  const awayId = computerIdOf(providers[0]?.id);
  const away = useStore((s) => s.computers.find((c) => c.id === (awayId ?? providers.find((p) => p.id === menu?.pid)?.computerId)));
  const own = awayId && managesModels(away) ? away : undefined;
  const theirs = useComputerChoices(own?.id ?? null, open || expanded);
  const settings: ModelChoices | null = own && theirs ? qualifyChoices(own.id, theirs) : localSettings;
  const saveChoices = async (patch: ModelChoices) => {
    if (own && theirs) {
      await saveComputerChoices(own.id, {
        ...patch,
        ...(patch.favoriteModels && { favoriteModels: patch.favoriteModels.map((key) => unqualify(own.id, key)) }),
        ...(patch.defaultProviderId && { defaultProviderId: unqualify(own.id, patch.defaultProviderId) }),
      });
      return;
    }
    await window.nekko.updateSettings(patch);
    refreshSettings();
  };
  const refused = (e: unknown) => useStore.getState().pushToast('error', e instanceof Error ? e.message : String(e));
  const setOpen = (next: boolean) => onOpenChange(next);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'all' | 'cloud' | 'local'>('all');
  // Which account each family is showing, when the user picked one to look at.
  const [viewing, setViewing] = useState<Record<string, string>>({});
  const [showMore, setShowMore] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => { if (!open) setViewing({}); }, [open]);
  useEffect(() => { if (!open && !expanded) setShowMore(new Set()); }, [open, expanded]);
  // Models per provider, fetched when the menu opens so the list covers every
  // provider (the `models` prop only holds the active provider's).
  const [byProvider, setByProvider] = useState<Record<string, ModelInfo[] | null>>({});
  // Live usage limits for every signed-in provider, so a model that can't run
  // right now can say so instead of quietly failing on send.
  const { byToken: limitsByToken, answered } = useProviderLimitsPortfolio(providers, open || expanded);
  const limitsOf = (p: ProviderConfig) => limitsByToken[limitsKeyFor(p) ?? ''];
  // Who each account is (Personal · Max, Acme · Team, an API key's name).
  const identities = useAccountIdentities(providers, open || expanded);
  const idOf = (p: ProviderConfig): AccountIdentity => identities[p.id] ?? { name: p.label };
  const families = useMemo(() => accountFamilies(providers), [providers]);
  const familyOfProvider = (p: ProviderConfig) => families.find((f) => f.providers.includes(p));
  // Agent apps share a family but are not accounts of one service: no account in the chip, no tabs.
  const multiAccount = (p: ProviderConfig) => p.kind !== 'acp-agent' && (familyOfProvider(p)?.providers.length ?? 0) > 1;
  /** "Claude · Acme" when the family has several accounts, else the family alone. */
  const accountLabel = (p: ProviderConfig) => {
    if (p.kind === 'acp-agent') return p.label;
    const f = familyOfProvider(p);
    return f && f.providers.length > 1 ? `${f.name} · ${idOf(p).name}` : (f?.name ?? p.label);
  };
  const nameOf = (p: ProviderConfig) => {
    const email = idOf(p).email;
    return email ? `${accountLabel(p)} · ${email}` : accountLabel(p);
  };
  // Under 600px (a phone, a folded screen) everything stacks in one scroll; under 1060px Cloud and
  // Local share a column so Fusion keeps its own (#4527).
  const widthNow = () => (typeof window !== 'undefined' && typeof window.innerWidth === 'number' ? window.innerWidth : 1200);
  const [viewport, setViewport] = useState(widthNow);
  useEffect(() => {
    if (!open && !expanded) return;
    const measure = () => setViewport(widthNow());
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open, expanded]);
  const narrow = viewport < 600;
  // The source filter only exists while searching: clearing the search puts it back on All.
  useEffect(() => { if (!query.trim()) setScope('all'); }, [query]);
  const bothKinds = scope === 'all' && providers.some((p) => servesLocalModels(p)) && providers.some((p) => !servesLocalModels(p));
  const fusionShown = allowAuto && !!fusion && !query.trim();
  const twoColumns = bothKinds && !narrow;
  const popoverWidth = narrow ? 480 : fusionShown ? (viewport >= 1060 && bothKinds ? 1000 : 760) : twoColumns ? 760 : 480;
  const ref = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<React.CSSProperties>({});
  useLayoutEffect(() => {
    if (!open || expanded) return;
    const position = () => {
      if (ref.current) setPlacement(pickerPlacement(ref.current.getBoundingClientRect(), window.innerWidth, window.innerHeight, popoverWidth, MIN_ANCHORED_PICKER_HEIGHT));
    };
    position();
    window.addEventListener('resize', position);
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && popupRef.current?.contains(event.target)) return;
      position();
    };
    document.addEventListener('scroll', onScroll, true);
    const observer = new ResizeObserver(position);
    if (ref.current) observer.observe(ref.current);
    return () => {
      window.removeEventListener('resize', position);
      document.removeEventListener('scroll', onScroll, true);
      observer.disconnect();
    };
  }, [open, expanded, popoverWidth]);

  useEffect(() => {
    if (!open || expanded) return;
    const onDoc = (e: MouseEvent) => {
      if (shouldDismissModelPickerPointer(e.target, ref.current, popupRef.current)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (isModelPickerEscape(e)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open, expanded]);

  // Each provider fills in as it answers. Waiting for all of them let one
  // unreachable server (a LAN box that is off) hold every other list, the
  // default model included, at "loading…" for as long as its connect hung.
  useEffect(() => {
    if (!open && !expanded) return;
    let live = true;
    for (const p of providers) {
      void withTimeout(window.nekko.listModels(p.id), MODEL_LIST_TIMEOUT_MS)
        .then((m) => m, () => null)
        .then((m) => { if (live) setByProvider((prev) => ({ ...prev, [p.id]: m })); });
    }
    return () => { live = false; };
  }, [open, expanded, providers]);
  const refreshEngine = async () => {
    const list = await window.nekko.listModels(ENGINE_PROVIDER_ID).catch(() => null);
    if (list) setByProvider((prev) => ({ ...prev, [ENGINE_PROVIDER_ID]: list }));
  };
  const awayActions = useModelRowActions(ENGINE_PROVIDER_ID, async () => {
    const pid = `@${own?.id}:${ENGINE_PROVIDER_ID}`;
    const list = await window.nekko.listModels(pid).catch(() => null);
    setByProvider((prev) => ({ ...prev, [pid]: list }));
  }, own);
  const deleteAway = async (modelId: string) => {
    if (!own) return;
    const list = await window.nekko.computerModels(own.id, 'engine:models') as LocalModel[] | null;
    const model = list?.find((m) => m.id === modelId);
    if (model) await awayActions.remove(model);
    else refused(tx('{computer} no longer has this model.', { computer: own.name }));
  };
  const pending = providers.some((p) => byProvider[p.id] === undefined && p.id !== providerId);

  const favSet = new Set(settings?.favoriteModels ?? []);
  const toggleFavorite = async (key: string) => {
    const next = nextFavoriteModels(settings?.favoriteModels, key);
    await saveChoices({ favoriteModels: next }).catch(refused);
  };

  const modelsOf = (pid: string): ModelInfo[] => {
    const listed = byProvider[pid] ?? (pid === providerId ? models : []);
    const provider = providers.find((p) => p.id === pid);
    return provider ? pickerModels(listed, { local: servesLocalModels(provider) }) : listed;
  };
  const q = query.trim().toLowerCase();
  const visibleProviders = providers.filter((p) => scope === 'all' || servesLocalModels(p) === (scope === 'local'));
  const groups = open || expanded ? filteredModelGroups(visibleProviders, modelsOf, query) : [];
  const recentModels = recent.map((key) => {
    const group = groups.find((g) => key.startsWith(`${g.provider.id}::`));
    const model = group?.models.find((m) => key === `${group.provider.id}::${m.id}`);
    return group && model ? { provider: group.provider, model } : null;
  }).filter((entry): entry is { provider: ProviderConfig; model: ModelInfo } => !!entry).slice(0, 5);
  const starred = groups.flatMap((g) =>
    g.models
      .filter((m) => favSet.has(`${g.provider.id}::${m.id}`) && !recentModels.some(({ provider, model }) => provider.id === g.provider.id && model.id === m.id))
      .map((m) => ({ provider: g.provider, model: m })),
  );
  const total = providers.reduce((n, p) => n + modelsOf(p.id).length, 0);
  const defaultProvider = visibleProviders.find(p => p.id === settings?.defaultProviderId);
  const defaultModel = defaultProvider ? modelsOf(defaultProvider.id).find(m => m.id === settings?.defaultModelId) : undefined;
  const defaultKey = settings?.defaultProviderId && settings?.defaultModelId ? settings.defaultProviderId + '::' + settings.defaultModelId : null;
  // Absence is only authoritative after this provider's catalog has loaded.
  const defaultStatus = !defaultProvider ? tx('Default · unavailable')
    : byProvider[defaultProvider.id] === null ? tx('Default · catalog could not load')
    : byProvider[defaultProvider.id] === undefined && defaultProvider.id !== providerId ? tx('Default · loading…')
    : tx('Default · unavailable');
  // Named from every provider: a filtered-out selection still says what it is.
  const currentProvider = allProviders.find((p) => p.id === providerId);
  const providerLabel = currentProvider ? nameOf(currentProvider) : tx('No provider');
  // `models` is the previous provider's until the new list lands; the picker may already hold it.
  const listed = providerId ? byProvider[providerId] : undefined;
  const currentModel = models.find((m) => m.id === modelId) ?? listed?.find((m) => m.id === modelId)
    // A chat saved on a family alias (`opus`) reads as the newest model of that family.
    ?? (modelId && currentProvider?.kind === 'claude-code' ? (() => {
      const to = resolveClaudeAlias(modelId, listed ?? models);
      return to === modelId ? undefined : (listed ?? models).find((m) => m.id === to);
    })() : undefined);
  // A Claude subscription chat gets its model picked by Claude Code: once it
  // has reported which version it resolved the chip reads that instead of the alias.
  const claudeCodeResolved = currentProvider?.kind === 'claude-code' && resolvedModelId
    ? shortModelName(resolvedModelId)
    : null;
  // Only while Fusion chooses: a picked model is already named.
  const next = modelId === AUTO_MODEL_ID ? fusionNext : undefined;
  const currentName =
    modelId === AUTO_MODEL_ID ? `${fusionOnly ? tx('Auto · {provider} only', { provider: fusionOnly }) : 'Auto'}${next ? ` → ${shortModelName(next.modelId, next.name)}` : ''}`
      : claudeCodeResolved
        ? claudeCodeResolved
        : currentModel ? modelRowLabel(currentModel, !!currentProvider && servesLocalModels(currentProvider)).name
        // An agent app's one model is the app: its list may not have landed yet.
        : currentProvider?.kind === 'acp-agent' && modelId ? currentProvider.label
        : modelId ?? tx('No model');
  // The chip shows the model and version only ("Opus 5.5"): the person knows whose model it is. The tooltip keeps the full name.
  const modelName = currentModel && modelId !== AUTO_MODEL_ID && !claudeCodeResolved && currentProvider?.kind !== 'acp-agent' ? shortModelName(currentModel.id, currentName) : currentName;
  const chipName = modelId && modelId !== AUTO_MODEL_ID && fusionActive ? `Auto · ${modelName}` : modelName;
  // The account rides along in the chip only when it is ambiguous.
  const chipAccount = currentProvider && modelId !== AUTO_MODEL_ID && multiAccount(currentProvider) ? idOf(currentProvider).name : null;

  const pick = (pid: string, mid: string) => {
    if (pid !== providerId) onProvider(pid);
    onModel(pid, mid);
    if (!expanded) setOpen(false);
  };

  /** The account a family is showing: the one picked to look at, else the chat's, else the first. */
  const shownAccount = (f: AccountFamily): ProviderConfig =>
    f.providers.find((p) => p.id === viewing[f.id]) ?? f.providers.find((p) => p.id === providerId) ?? f.providers[0];
  /**
   * An account tab. On the chat's own family it moves the chat to the same
   * model on that account when the account offers it (one click to switch);
   * otherwise, and on any other family, it shows that account's models.
   */
  const chooseAccount = (f: AccountFamily, p: ProviderConfig) => {
    setViewing((prev) => ({ ...prev, [f.id]: p.id }));
    const ownFamily = !!currentProvider && f.providers.includes(currentProvider);
    if (ownFamily && p.id !== providerId && modelId && modelId !== AUTO_MODEL_ID && modelsOf(p.id).some((m) => m.id === modelId)) pick(p.id, modelId);
  };
  const accountTabTitle = (f: AccountFamily, p: ProviderConfig) => {
    const id = idOf(p);
    const who = [identityLine(id), id.email !== id.name ? id.email : ''].filter(Boolean).join(' · ');
    if (p.id === providerId) return tx('{who} (this chat)', { who });
    const ownFamily = !!currentProvider && f.providers.includes(currentProvider);
    const list = byProvider[p.id];
    if (ownFamily && modelId && modelId !== AUTO_MODEL_ID && list?.some((m) => m.id === modelId)) return tx('{who}: move this chat to {model} here', { who, model: currentName });
    if (ownFamily && modelId && modelId !== AUTO_MODEL_ID && list) return tx('{who}: does not offer {model}, pick one of its models', { who, model: currentName });
    return tx('{who}: show its models', { who });
  };

  /**
   * Why a model can't be run, or null when it can. Provider-agnostic: the
   * catalog's own claim (a model gated behind a bigger plan) combined with the
   * live usage windows for whichever account this provider signs in as.
   */
  const availabilityOf = (p: ProviderConfig, m: ModelInfo) =>
    resolveModelAvailability({ model: m, provider: p, limits: limitsOf(p) });

  /** `account`: name the row's account (search across a family's accounts); `family`: and its family too (pinned rows). */
  const row = (p: ProviderConfig, m: ModelInfo, showAccount: false | 'account' | 'family') => {
    const key = `${p.id}::${m.id}`;
    const fav = favSet.has(key);
    const selected = p.id === providerId && modelId === m.id;
    const answersNext = next?.providerId === p.id && next.modelId === m.id;
    const local = servesLocalModels(p);
    const price = formatModelPriceLabel({ modelId: m.id, auth: p.auth, isLocal: local, pricing: modelPricing(m) });
    // A blocked model stays in the list and says why. Hiding it makes a model
    // that exists look like one the app never heard of.
    const availability = availabilityOf(p, m);
    // What this Claude plan includes for the model (Fable on Pro runs on
    // credits, on Max up to half the week): said, never enforced. A Fable
    // window Claude Code reports spent, on an account with credits, still runs
    // (on credits), so it is not "Limit reached".
    const plan = p.kind === 'claude-code' ? idOf(p).plan : undefined;
    const now = Date.now();
    const planUsage = plan ? claudePlanUsageNotice({ modelId: m.id, subscriptionType: plan, limits: limitsOf(p), now }) : null;
    const onCredits = availability.reason === 'rate-limited' && claudeSpentRunsOnCredits({ modelId: m.id, subscriptionType: plan, limits: limitsOf(p), now });
    const blocked = availability.status === 'blocked' && !onCredits;
    const why = availability.detail ?? blockLabel(availability);
    // Paths and load settings belong in the details, not beside the model name.
    const label = modelRowLabel(m, local);
    const claudeVersion = p.kind === 'claude-code' && selected && resolvedModelId ? shortModelName(resolvedModelId) : null;
    const detail = blocked ? why : local && m.config?.draftModelId ? draftLine(m, label.name) : local ? undefined : label.sub;
    const planNote = plan ? claudePlanNote(m.id, plan, now) : null;
    const planLabel = onCredits ? 'Uses usage credits' : planNote?.label ?? null;
    const meta = showAccount === 'family' ? accountLabel(p) : showAccount === 'account' ? idOf(p).name : key === defaultKey ? null : (p.kind === 'claude-code' ? planLabel : (m.availability?.detail ?? price));
    const tip = p.kind === 'claude-code'
      ? [claudeVersion ? tx('Currently {version} · Claude Code chooses the version', { version: claudeVersion }) : tx('Claude Code chooses the version when the chat starts'), onCredits ? planUsage?.text : planNote?.detail].filter(Boolean).join('\n')
      : [label.name, detail ?? meta].filter(Boolean).join(' · ');
    const option = (
      <button
        type="button"
        role="option"
        aria-selected={selected}
        aria-disabled={blocked}
        disabled={blocked}
        className="quiet-row min-w-0 flex-1"
        onClick={() => pick(p.id, m.id)}
        title={local ? undefined : tip}
      >
        {m.loaded && <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: 'var(--success)' }} title={tx('Loaded in memory')} />}
        <span className={`flex min-w-0 flex-1 ${detail && local ? 'flex-col' : 'items-baseline gap-2'}`}>
          <span className={`min-w-0 truncate text-xs font-medium leading-tight ${blocked ? 'text-ink-faint' : selected || answersNext ? 'text-accent' : 'text-ink'}`} data-model-name>{claudeVersion ? `${label.name} (${claudeVersion})` : label.name}</span>
          {detail && <span className={`min-w-0 truncate text-2xs ${blocked ? '' : 'text-ink-faint'}`} style={blocked ? { color: 'var(--danger)' } : undefined} title={detail}>{blocked ? `${blockLabel(availability)} · ${why}` : detail}</span>}
        </span>
        {answersNext && <span className="shrink-0 text-2xs text-accent" title={next.reason} data-fusion-next>{tx('Next reply')}</span>}
        {key === defaultKey && <span className="shrink-0 text-2xs text-accent">{tx('Default')}</span>}
        {meta && <span className="max-w-[45%] shrink truncate text-2xs text-ink-faint" title={showAccount ? nameOf(p) : meta}>{meta}</span>}
        {selected && <CheckIcon className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />}
      </button>
    );
    return (
      <div
        key={key}
        onContextMenu={readOnly ? undefined : (e) => { e.preventDefault(); setMenu({x:e.clientX,y:e.clientY,pid:p.id,mid:m.id}); }}
        className="group/row flex w-full min-w-0 items-center rounded-lg"
        data-model-row
      >
        {local ? <LocalModelDetails model={m} name={label.name} onChanged={!readOnly && p.id === ENGINE_PROVIDER_ID && !p.computerId ? refreshEngine : undefined}>{option}</LocalModelDetails> : option}
        {!readOnly && <button
          type="button"
          className={`shrink-0 rounded-md p-2 ${fav ? 'text-accent' : 'text-ink-faint opacity-0 hover:text-ink focus-visible:opacity-100 group-hover/row:opacity-100 touch:opacity-100'}`}
          title={fav ? tx('Unstar') : tx('Star (pin to the top of this list)')}
          aria-label={fav ? tx('Unstar {name}', { name: m.name }) : tx('Star {name}', { name: m.name })}
          aria-pressed={fav}
          onClick={() => toggleFavorite(key)}
        >
          <StarIcon className="h-3.5 w-3.5" filled={fav} />
        </button>}
      </div>
    );
  };

  /**
   * The draft a base runs with, as its row's second line: the pairing a chat
   * picks the base by. The draft itself is not a row (pickerModels hides it).
   */
  const draftLine = (m: ModelInfo, fallback: string): string => {
    const id = m.config?.draftModelId ?? '';
    // The server's own list, not the picker's: the draft is hidden from the
    // list but its name still labels the base's pairing.
    const draft = (byProvider[m.providerId] ?? (m.providerId === providerId ? models : [])).find((d) => d.id === id);
    const name = draft ? modelRowLabel(draft, true).name : modelRowLabel({ id, name: id }, true).name || fallback;
    return tx('Draft: {name}', { name });
  };

  /** One provider's rows (a local server's split by folder), with its default even when missing. */
  const providerRows = (p: ProviderConfig, showAccount: false | 'account' = false) => {
    const matches = groups.find((group) => group.provider.id === p.id)?.models ?? [];
    const keepIds = new Set<string>();
    if (providerId === p.id && modelId) keepIds.add(modelId);
    if (next?.providerId === p.id) keepIds.add(next.modelId);
    if (defaultProvider?.id === p.id && defaultModel) keepIds.add(defaultModel.id);
    // Quick-access copies never replace the original under its provider.
    for (const m of matches) if (favSet.has(`${p.id}::${m.id}`)) keepIds.add(m.id);
    for (const entry of recentModels) if (entry.provider.id === p.id) keepIds.add(entry.model.id);
    const { featured, more } = q ? { featured: matches, more: [] }
      : curateProviderModels(matches, { local: servesLocalModels(p), keepIds });
    const openMore = showMore.has(p.id);
    const missingDefault = defaultProvider?.id === p.id && !defaultModel && !q;
    const renderRows = (list: ModelInfo[]) => {
      const locations = new Map<string, ModelInfo[]>();
      for (const m of list) {
        const loc = m.details?.location ?? '';
        const group = locations.get(loc);
        if (group) group.push(m);
        else locations.set(loc, [m]);
      }
      return [...locations].map(([loc, ms]) => (
        <React.Fragment key={loc}>
          {locations.size > 1 && loc && !/[\\/]/.test(loc) && <p className="truncate px-3 pb-1 pt-2 text-2xs text-ink-faint" title={loc}>{loc}</p>}
          {ms.map((m) => row(p, m, showAccount))}
        </React.Fragment>
      ));
    };
    return {
      count: featured.length + more.length + (missingDefault ? 1 : 0),
      node: <>
        {missingDefault && <button type="button" role="option" disabled aria-disabled="true" className="quiet-row text-xs text-ink-faint">{settings?.defaultModelId} <span className="text-2xs">{defaultStatus}</span></button>}
        {renderRows(featured)}
        {more.length > 0 && (
          <button type="button" className="quiet-row text-xs" aria-expanded={openMore} data-model-show-more
            onClick={() => setShowMore((prev) => {
              const next = new Set(prev);
              if (next.has(p.id)) next.delete(p.id);
              else next.add(p.id);
              return next;
            })}>
            <span className="font-medium text-ink-soft">{openMore ? tx('Show less') : tx('Show more ({n})', { n: more.length })}</span>
          </button>
        )}
        {openMore && more.length > 0 && <div className="motion-safe:animate-[fade_var(--dur-med)_var(--ease-out)]" data-model-more>{renderRows(more)}</div>}
      </>,
    };
  };

  // Group headings: the family is what you scan for, in ink a size up from the rows.
  const heading = (label: string) => <span data-provider-heading>{label}</span>;

  const familyGroup = (f: AccountFamily, column: ProviderConfig[]) => {
    const members = f.providers.filter((p) => column.includes(p));
    if (!members.length) return null;
    const several = members.length > 1;
    const shown = several && !q ? (members.includes(shownAccount(f)) ? shownAccount(f) : members[0]) : null;
    // Searching spans every account of the family, each row naming its account.
    const listed = q || !several ? members : [shown!];
    const rows = listed.map((p) => ({ p, ...providerRows(p, several && q ? 'account' : false) }));
    const meterProvider = shown ?? (members.length === 1 ? members[0] : null);
    const hasMeter = !q && !!meterProvider && !!limitsKeyFor(meterProvider) && modelsOf(meterProvider.id).length > 0;
    // While searching, a family with no match drops out entirely. Otherwise a
    // family whose server has not answered yet stays: dropping it would hide a
    // Model Server (a connected computer's, say) until its list lands.
    const unanswered = members.some((p) => byProvider[p.id] === undefined);
    if (!rows.some((r) => r.count) && (q || (!hasMeter && !several)) && !unanswered) return null;
    // With tabs, the account on show says its own email and which account it is
    // under them ("me@x · Organization · Team"); the heading stays the family.
    const email = several ? undefined : idOf(members[0]).email;
    // One account: its own name and plan ride in the heading's meta, since there are no tabs to say it.
    const single = !several ? identityLine(idOf(members[0])) : '';
    const metaText = [single !== f.name ? single : '', email].filter(Boolean).join(' · ');
    const shownId = shown ? idOf(shown) : undefined;
    // The tab already says the plan; this says whose login it is and which account on it.
    const whoLine = !shownId?.email ? '' : [shownId.email, shownId.organization ? 'Organization' : shownId.plan ? 'Personal plan' : ''].filter(Boolean).join(' · ');
    const claudeSwitch = !!shown && shown.kind === 'claude-code' && currentProvider?.kind === 'claude-code' && members.filter((p) => p.kind === 'claude-code').length > 1;
    return (
      <Group key={f.id} as="div" dense role="group" label={f.name} title={heading(f.name)} meta={metaText && <span data-account-email title={metaText}>{metaText}</span>} data-provider-group={f.id}>
        {several && !q && (
          <div className="px-1 pb-1" data-account-switcher>
            <QuietTabs
              label={tx('{name} account', { name: f.name })}
              role="radiogroup"
              value={shown!.id}
              onChange={(id) => { const p = members.find((x) => x.id === id); if (p) chooseAccount(f, p); }}
              items={members.map((p) => ({
                value: p.id,
                label: idOf(p).name,
                hint: idOf(p).hint,
                title: accountTabTitle(f, p),
                icon: p.id === providerId ? <span className="h-1.5 w-1.5 shrink-0 self-center rounded-full bg-accent" aria-label={tx('This chat')} /> : undefined,
              }))}
            />
            {whoLine && <p className="truncate px-2 pt-1 text-2xs text-ink-soft" data-account-who title={whoLine}>{whoLine}</p>}
            {claudeSwitch && <p className="px-2 pt-1 text-2xs text-ink-faint">{tx('Switching starts a new Claude Code conversation; history stays here.')}</p>}
          </div>
        )}
        {hasMeter && <ProviderUsageMeters compact limits={limitsOf(meterProvider!)} answered={answered.has(limitsKeyFor(meterProvider!)!)} />}
        {rows.map((r) => <React.Fragment key={r.p.id}>{r.node}</React.Fragment>)}
        {several && !q && shown && rows[0]?.count === 0 && (
          <p className="px-3 py-1 text-2xs text-ink-faint">{byProvider[shown.id] === undefined ? tx('Loading models…') : byProvider[shown.id] === null ? tx("Could not load this account's models.") : tx('No models on this account.')}</p>
        )}
      </Group>
    );
  };

  const pinnedGroup = (label: string, entries: { provider: ProviderConfig; model: ModelInfo }[], column: ProviderConfig[]) => {
    const list = entries.filter((s) => column.includes(s.provider) && `${s.provider.id}::${s.model.id}` !== defaultKey);
    if (!list.length || q) return null;
    return <Group as="div" dense title={<span className="text-xs font-medium text-ink-soft">{label}</span>}>{list.map((s) => row(s.provider, s.model, 'family'))}</Group>;
  };

  // Built only while it shows: every chat has a picker, and a closed one drew its whole list on each render (#1998).
  const popup = () => {
    const columns = [
      { id: 'cloud', label: tx('Cloud'), models: tx('Cloud models'), Icon: CloudIcon, providers: visibleProviders.filter((p) => !servesLocalModels(p)) },
      { id: 'local', label: tx('Local'), models: tx('Local models'), Icon: LaptopIcon, providers: visibleProviders.filter((p) => servesLocalModels(p)) },
    ].filter((column) => column.providers.length > 0);

    // Fusion is a column of its own (#4527): beside Cloud and Local on a wide window, beside the two of
    // them sharing a column at medium width, and first in one scroll on a narrow one. It steps aside
    // while searching for a model.
    const fusionNode = fusionShown ? fusion!(providers.map((p) => ({ provider: p, models: modelsOf(p.id) })), pending) : null;
    const layout: 'stack' | 'three' | 'two' | 'models' = narrow
      ? 'stack'
      : fusionNode ? (columns.length === 2 && viewport >= 1060 ? 'three' : 'two') : 'models';
    // Partial dividers: the line stops short of the menu's edges instead of running border to border.
    const hairline = (stack: boolean) => (stack ? { background: 'linear-gradient(var(--line), var(--line)) no-repeat top center / calc(100% - 24px) 1px', marginTop: 'var(--q-group)', paddingTop: 16 } : { background: 'linear-gradient(var(--line), var(--line)) no-repeat left center / 1px calc(100% - 24px)' });
    /** One source's models. `own`: it scrolls by itself, side by side with the others. */
    const modelSection = (column: (typeof columns)[number], index: number, own: boolean) => (
      <section key={column.id} aria-label={column.models} className={own ? 'flex min-h-0 min-w-0 flex-col' : 'min-w-0'} style={index > 0 ? hairline(!own) : undefined} data-model-column={column.id}>
        {/* The same glyphs as the Cloud and Local source filters, beside each column's header (#2482). */}
        {(columns.length === 2 || fusionNode) && <h3 className="quiet-group-label-dense flex shrink-0 items-center gap-1.5 px-4 pb-2"><column.Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{column.label}</h3>}
        <div className={own ? 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-1' : 'px-1'} data-model-scroll={column.id}>
          {pinnedGroup(tx('Recent'), recentModels, column.providers)}
          {pinnedGroup(tx('★ Starred'), starred, column.providers)}
          {families.map((f) => familyGroup(f, column.providers))}
          {q && !groups.some((g) => column.providers.includes(g.provider)) && <p className="px-3 py-1 text-2xs text-ink-faint">{tx('No matches.')}</p>}
        </div>
      </section>
    );
    const fusionColumn = (scrolls: boolean) => fusionNode && (
      <div className={scrolls ? 'flex min-h-0 min-w-0 flex-col overflow-y-auto overscroll-contain' : 'min-w-0'} style={scrolls ? hairline(false) : undefined} data-model-fusion={scrolls ? 'column' : 'stack'}>{fusionNode}</div>
    );
    const searching = !!query.trim();

    return (
          <div ref={popupRef} style={expanded ? undefined : placement} className={expanded ? 'flex h-full min-h-0 w-full flex-col text-left' : 'quiet-popover fixed z-50 flex flex-col overflow-y-auto overscroll-contain p-2'} data-model-picker data-model-layout={layout}>
            {(expanded || searching || total > 1) && (
              // One long field; the All / Cloud / Local filter only appears inside it once there is a search term.
              <div className="relative mb-2 flex shrink-0 items-center px-1">
                <input
                  className="quiet-field min-w-0 flex-1 text-xs"
                  style={searching ? { paddingRight: 220 } : undefined}
                  placeholder={tx('Search models')}
                  value={query}
                  autoFocus={!expanded}
                  aria-label={tx('Filter models')}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {searching && <div role="group" aria-label={tx('Model source')} className="absolute right-2 flex items-center gap-1" data-model-source>
                  {([
                    ['all', msg('All'), msg('All models'), GridIcon], ['cloud', msg('Cloud'), msg('Cloud models'), CloudIcon], ['local', msg('Local'), msg('Local models'), LaptopIcon],
                  ] as const).map(([value, label, title, Icon]) => (
                    <button key={value} type="button" aria-pressed={scope === value}
                      title={tx(title)}
                      onClick={() => setScope(value)}
                      className="quiet-tab items-center">
                      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{tx(label)}
                    </button>
                  ))}
                </div>}
              </div>
            )}
            <div className={`flex flex-1 flex-col ${expanded ? 'min-h-0' : narrow ? 'min-h-8' : 'min-h-14'}`} role="listbox" aria-label={tx('Model')}>
              {providers.length === 0 && <p className="px-3 py-1 text-2xs text-ink-faint">{tx('No provider configured.')}</p>}
              {providers.length > 0 && groups.length === 0 && (
                <p className="px-3 py-1 text-2xs text-ink-faint">{q ? tx('No models match.') : pending ? tx('Loading models…') : tx('No models available.')}</p>
              )}
              {layout === 'stack' ? (
                // Narrow: one scroll, Fusion first so the easy option is what a small screen shows.
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-model-columns={columns.length}>
                  {fusionColumn(false)}
                  {columns.map((column, index) => modelSection(column, fusionNode ? index + 1 : index, false))}
                </div>
              ) : layout === 'three' ? (
                <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.3fr)]" data-model-columns={3}>
                  {columns.map((column, index) => modelSection(column, index, true))}
                  {fusionColumn(true)}
                </div>
              ) : layout === 'two' ? (
                <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]" data-model-columns={2}>
                  <div className="min-h-0 min-w-0 overflow-y-auto overscroll-contain">{columns.map((column, index) => modelSection(column, index, false))}</div>
                  {fusionColumn(true)}
                </div>
              ) : (
                <div className={`grid min-h-0 flex-1 ${columns.length === 2 ? 'grid-cols-2' : 'grid-cols-1'}`} data-model-columns={columns.length}>
                  {columns.map((column, index) => modelSection(column, index, true))}
                </div>
              )}
            </div>
            {footer}
          </div>
    );
  };

  return (
    // min-w-20: squeezed by a phone-width strip, the chip used to wrap its name one letter per line.
    <div ref={ref} className={expanded ? 'h-full min-h-0 w-full min-w-0' : 'relative min-w-20 max-w-[260px]'}>
      {menu && <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}><ContextAction onClick={() => { void saveChoices({ defaultProviderId: menu.pid, defaultModelId: menu.mid }).catch(refused); setMenu(null); }}>{tx('Set as default')}</ContextAction>
        {own && menu.pid === `@${own.id}:${ENGINE_PROVIDER_ID}` && <ContextAction onClick={() => { void deleteAway(menu.mid).catch(refused); setMenu(null); }}>{tx('Delete from {computer}…', { computer: own.name })}</ContextAction>}
        {managesModels(away) && <ContextAction onClick={() => { useStore.getState().openComputerModels(away.id); setMenu(null); setOpen(false); }}>{tx('Manage models on {computer}', { computer: away.name })}</ContextAction>}
      </ContextMenu>}
      {!expanded && <button
        className="ctl-menu lifted-chip max-w-full"
        data-model-trigger
        style={unavailableModel ? { borderColor: 'var(--warning)', color: 'var(--warning)' } : needsChoice ? { borderColor: 'var(--accent)', color: 'var(--accent)' } : undefined}
        data-model-unavailable={unavailableModel ? true : undefined}
        onClick={() => setOpen(!open)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={unavailableModel ? tx('{model} is not available right now. Pick a model again.', { model: unavailableModel }) : needsChoice ? tx('This chat has no model yet - pick one') : next ? tx('Nekko will run your next message on {name}. {reason}', { name: next.name, reason: next.reason }) : tx('Model: {model} · {provider}', { model: fusionActive && modelId !== AUTO_MODEL_ID ? `Auto · ${currentName}` : currentName, provider: providerLabel })}
      >
        {/* A chip asking for a model has no effort to show. */}
        {!needsChoice && !unavailableModel && leading}
        {(fusionActive || modelId === AUTO_MODEL_ID) && !needsChoice && !unavailableModel && <FusionIcon className="h-3.5 w-3.5 shrink-0 text-accent" />}
        <span className="min-w-0 truncate text-left" data-model-chip-name>{unavailableModel ? <><s className="opacity-80">{unavailableModel}</s> {tx('· unavailable')}</> : needsChoice ? tx('Choose a model') : placeholder && !modelId ? placeholder : chipName}</span>
        {chipAccount && !unavailableModel && !needsChoice && <span className="min-w-0 max-w-[96px] shrink truncate text-ink-faint" data-model-chip-account>{chipAccount}</span>}
        <span className="ctl-caret shrink-0">▾</span>
      </button>}
      {/* Portalled out of the pane's overflow clipping and clamped to the viewport. */}
      {(open || expanded) && (
        expanded ? popup() : createPortal(popup(), document.body)
      )}
    </div>
  );
}
