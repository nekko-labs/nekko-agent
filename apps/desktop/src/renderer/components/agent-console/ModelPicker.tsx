import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { pickerPlacement } from './pickerPlacement.js';
import { MODEL_LIST_TIMEOUT_MS, filteredModelGroups, isModelPickerEscape, modelRowLabel, loadedFirst, nextFavoriteModels, orderPickerGroups, pickerModels, readAlwaysDetails, readFoldedParts, readGroupOrder, saveAlwaysDetails, saveFoldedParts, saveGroupOrder, type PickerPart, servesLocalModels, shouldDismissModelPickerPointer, withTimeout } from './modelPickerInteractions.js';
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
import { Toggle } from '../primitives/index.js';
import { ArrowUpIcon, CheckIcon, ChevronIcon, CloudIcon, GridIcon, GripIcon, LaptopIcon, PlusIcon, SlidersIcon, StarIcon } from '../../icons.js';
import { LocalModelDetails } from './LocalModelDetails.js';
import { FusionIcon } from '../../gentleface-icons.js';
import type { FusionCatalog } from './FusionColumn.js';
import { managesModels, qualifyChoices, saveComputerChoices, unqualify, useComputerChoices, type ModelChoices } from '../../computerChoices.js';
import { ENGINE_PROVIDER_ID } from '../engine/localModelShortcuts.js';
import { useModelRowActions } from '../engine/ModelRowActions.js';
import { formatBytes, formatTokens } from '../runtimes/verdict.js';
import { CloudModelPanel, ModelPane, OtherLocalPanel } from './ModelPane.js';
import { serverOf, usePickerServers } from './usePickerServers.js';
import { useRowFollow } from './useRowFollow.js';
import { tx, useTexts, msg } from '../../texts.js';

// Search, Effort, padding, a column heading, and room to reach a model row.
const MIN_ANCHORED_PICKER_HEIGHT = 144;
const MAX_PICKER_HEIGHT = 680;
const LIST_WIDTH = 420;
const PANE_WIDTH = 400;
/** The details of Automatic, where a model's key would be. */
const AUTO_KEY = '__automatic__';

// The load controls and their planner come with the first local model looked at.
const LocalModelPanel = React.lazy(() => import('./LocalModelPanel.js').then((m) => ({ default: m.LocalModelPanel })));

/**
 * Provider + model as one legible control: a chip naming the current model
 * (and, when its family has several, the account) that opens one list with the
 * details of a model beside it. This computer's models come first, then
 * connected computers', then the cloud's; what is loaded leads its own
 * computer's group. Picking keeps the picker open: what it changed shows at once. A family with several accounts (a personal Claude plan and an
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
  onAutomatic,
  automaticUnavailable,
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
   * Automatic's settings (#4527), the details of the list's first row, given
   * every model the picker has listed.
   */
  fusion?: (catalog: FusionCatalog, pending: boolean) => React.ReactNode;
  /** The switch on Automatic's row. */
  onAutomatic?: (on: boolean, catalog: FusionCatalog) => void;
  automaticUnavailable?: string;
}) {
  useTexts();
  // A provider switched off on the Models page is neither listed nor contacted. Agent apps
  // (OpenCode, Hermes, ...) are not models, so the picker never lists them; a chat already
  // running on one still names it in the chip. The exception is an app that is how a
  // subscription runs (Antigravity CLI for a Google AI plan), listed as Claude Code is.
  // Keep the catalog effect stable when its own responses update the picker.
  const providers = useMemo(() => allProviders.filter((p) => (p.kind !== 'acp-agent' || !!agentAppPlan(p)) && p.enabled !== false && (!filterProviders || filterProviders(p))), [allProviders, filterProviders]);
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
  // Where the person moved the groups to, on this device.
  const [order, setOrder] = useState<string[]>(readGroupOrder);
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
  const families = useMemo(() => orderPickerGroups(accountFamilies(providers), order), [providers, order]);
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
  // Too narrow for the list and the details side by side: one replaces the other.
  const widthNow = () => (typeof window !== 'undefined' && typeof window.innerWidth === 'number' ? window.innerWidth : 1200);
  const [viewport, setViewport] = useState(widthNow);
  useEffect(() => {
    if (!open && !expanded) return;
    const measure = () => setViewport(widthNow());
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open, expanded]);
  const narrow = viewport < LIST_WIDTH + PANE_WIDTH + 32;
  // The source filter only exists while searching: clearing the search puts it back on All.
  useEffect(() => { if (!query.trim()) setScope('all'); }, [query]);
  // The picker in a form or a menu (`expanded`) and one that only chooses (`readOnly`) are the list alone.
  const hasPane = !expanded && !readOnly;
  const fusionShown = allowAuto && !!fusion && hasPane;
  const [always, setAlways] = useState(readAlwaysDetails);
  // What someone asked to see the details of; otherwise they are the chat's own model's.
  const [look, setLook] = useState<string | null>(null);
  useEffect(() => { if (!open) setLook(null); }, [open]);
  const [saved, setSaved] = useState(true);
  const currentKey = modelId === AUTO_MODEL_ID || (fusionActive && !modelId) ? (fusionShown ? AUTO_KEY : null) : providerId && modelId ? `${providerId}::${modelId}` : null;
  const shownKey = !hasPane ? null : look ?? (always && !narrow ? currentKey : null);
  const popoverWidth = narrow ? LIST_WIDTH : shownKey ? LIST_WIDTH + PANE_WIDTH : LIST_WIDTH;
  const [dragging, setDragging] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<React.CSSProperties>({});
  useLayoutEffect(() => {
    if (!open || expanded) return;
    const position = () => {
      if (ref.current) setPlacement(pickerPlacement(ref.current.getBoundingClientRect(), window.innerWidth, window.innerHeight, popoverWidth, MIN_ANCHORED_PICKER_HEIGHT, MAX_PICKER_HEIGHT));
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
      // A question asked from the details (install, delete) is over the picker, not outside it.
      if (document.querySelector('[aria-modal="true"]')) return;
      if (shouldDismissModelPickerPointer(e.target, ref.current, popupRef.current)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (isModelPickerEscape(e) && !document.querySelector('[aria-modal="true"]')) setOpen(false); };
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
  const refreshList = async (pid: string) => {
    const list = await window.nekko.listModels(pid).catch(() => null);
    if (list) setByProvider((prev) => ({ ...prev, [pid]: list }));
  };
  const refreshEngine = () => refreshList(ENGINE_PROVIDER_ID);
  const servers = usePickerServers(providers, open && hasPane, (pid) => void refreshList(pid));
  const makeDefault = (pid: string, mid: string) => saveChoices({ defaultProviderId: pid, defaultModelId: mid }).then(() => setSaved(true), (e) => { setSaved(false); refused(e); });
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
    await saveChoices({ favoriteModels: next }).then(() => setSaved(true), (e) => { setSaved(false); refused(e); });
  };

  const modelsOf = (pid: string): ModelInfo[] => {
    const listed = byProvider[pid] ?? (pid === providerId ? models : []);
    const provider = providers.find((p) => p.id === pid);
    return provider ? pickerModels(listed, { local: servesLocalModels(provider) }) : listed;
  };
  /** In memory, or on its way in: these lead their computer's group. */
  const active = (p: ProviderConfig, m: ModelInfo) => { const st = servers.stateOf(p, m.id, m.loaded); return st !== 'idle'; };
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
    // A picker that only chooses is done; the chat's stays open, showing what it is now on.
    if (!expanded && readOnly) setOpen(false);
    setLook(null);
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
  const row = (p: ProviderConfig, m: ModelInfo, showAccount: false | 'account' | 'family', section = 'list') => {
    const key = `${p.id}::${m.id}`;
    const fav = favSet.has(key);
    const selected = p.id === providerId && modelId === m.id;
    const answersNext = next?.providerId === p.id && next.modelId === m.id;
    const local = servesLocalModels(p);
    const state = local ? servers.stateOf(p, m.id, m.loaded) : 'idle';
    const server = local ? servers.of(p) : undefined;
    const resident = server?.resident.get(m.id);
    const progress = server?.loading.get(m.id);
    const rowKey = `${section}|${key}`;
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
    // What a loaded model holds is why someone looks at it; the rest say their size.
    const held = state === 'loading' ? (progress !== undefined ? tx('Loading {n}%', { n: Math.round(progress * 100) }) : tx('Loading…'))
      : state === 'unloading' ? tx('Unloading…')
      : state === 'loaded' && resident ? [tx('Loaded'), resident.vramBytes ?? resident.sizeBytes ? formatBytes((resident.vramBytes ?? resident.sizeBytes)!) : null, resident.contextLength ? tx('{tokens} context', { tokens: formatTokens(resident.contextLength) }) : null].filter(Boolean).join(' · ') : undefined;
    const draftText = local && m.config?.draftModelId ? draftLine(m, label.name) : undefined;
    const detail = blocked ? why : local ? [held, draftText].filter(Boolean).join(' · ') || undefined : label.sub;
    const planNote = plan ? claudePlanNote(m.id, plan, now) : null;
    const planLabel = onCredits ? 'Uses usage credits' : planNote?.label ?? null;
    const meta = showAccount === 'family' ? accountLabel(p) : showAccount === 'account' ? idOf(p).name : key === defaultKey ? null : (p.kind === 'claude-code' ? planLabel : local && hasPane ? (m.sizeBytes ? formatBytes(m.sizeBytes) : null) : (m.availability?.detail ?? price));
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
        {(state === 'loaded' || state === 'unloading') && <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: 'var(--success)' }} title={tx('Loaded in memory')} />}
        {state === 'loading' && <span className="h-1.5 w-1.5 shrink-0 rounded-full motion-safe:animate-pulse" style={{ background: 'var(--warning)' }} title={tx('Loading…')} />}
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
    const looked = hasPane && shownKey === key;
    const canLoad = hasPane && local && servers.canLoad(p);
    const quiet = 'opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100 touch:opacity-100';
    return (
      <div
        key={rowKey}
        onContextMenu={readOnly ? undefined : (e) => { e.preventDefault(); setMenu({x:e.clientX,y:e.clientY,pid:p.id,mid:m.id}); }}
        className={`group/row flex w-full min-w-0 items-center rounded-lg transition-colors duration-(--dur-med) ${looked ? 'bg-accent-soft' : ''}`}
        data-model-row
        data-row-key={rowKey}
        data-load-state={local ? state : undefined}
      >
        {local && !hasPane ? <LocalModelDetails model={m} name={label.name} onChanged={!readOnly && p.id === ENGINE_PROVIDER_ID && !p.computerId ? refreshEngine : undefined}>{option}</LocalModelDetails> : option}
        {canLoad && <button type="button" data-row-control="load" aria-disabled={state === 'loading' || state === 'unloading' || undefined}
          className={`btn btn-ghost shrink-0 px-2! text-xs ${state === 'idle' ? 'text-ink-faint hover:text-ink' : ''}`}
          aria-label={state === 'loaded' ? tx('Unload {name}', { name: label.name }) : tx('Load {name}', { name: label.name })}
          onClick={() => {
            if (state === 'loading' || state === 'unloading') return;
            follow(rowKey, 'load');
            void (state === 'loaded' ? servers.unload(p, m.id) : servers.load(p, m.id));
          }}>{state === 'loaded' || state === 'unloading' ? tx('Unload') : tx('Load')}</button>}
        {hasPane && <button type="button" data-row-control="details" data-configure-model={local || undefined} aria-pressed={looked}
          className={`inline-flex size-7 touch:size-11 shrink-0 items-center justify-center rounded-md transition-colors hover:text-ink ${looked ? 'text-accent' : 'text-ink-faint'}`}
          aria-label={tx('Model details: {name}', { name: label.name })} title={tx('Details')}
          onClick={() => setLook(look === key && !always ? null : key)}>
          <SlidersIcon className="h-3.5 w-3.5" aria-hidden="true" />
        </button>}
        {!readOnly && <button
          type="button"
          className={`shrink-0 rounded-md p-2 ${fav ? 'text-accent' : `text-ink-faint hover:text-ink ${quiet}`}`}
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
    const local = servesLocalModels(p);
    const found = groups.find((group) => group.provider.id === p.id)?.models ?? [];
    const matches = local ? loadedFirst(found, (m) => active(p, m)) : found;
    const keepIds = new Set<string>();
    if (providerId === p.id && modelId) keepIds.add(modelId);
    if (next?.providerId === p.id) keepIds.add(next.modelId);
    if (defaultProvider?.id === p.id && defaultModel) keepIds.add(defaultModel.id);
    // Quick-access copies never replace the original under its provider.
    for (const m of matches) if (favSet.has(`${p.id}::${m.id}`)) keepIds.add(m.id);
    for (const entry of recentModels) if (entry.provider.id === p.id) keepIds.add(entry.model.id);
    // A downloaded model is one someone chose to have: none of them wait behind Show more.
    const { featured, more } = q || local ? { featured: matches, more: [] }
      : curateProviderModels(matches, { keepIds });
    const openMore = showMore.has(p.id);
    const missingDefault = defaultProvider?.id === p.id && !defaultModel && !q;
    // One flat run of rows: a model that moves up is the same row, not a new one under another folder.
    const renderRows = (list: ModelInfo[]) => {
      const up = local ? loadedFirst(list, (m) => active(p, m)) : list;
      const lead = local ? up.filter((m) => active(p, m)) : [];
      const locations = new Map<string, ModelInfo[]>();
      for (const m of up.slice(lead.length)) {
        const loc = m.details?.location ?? '';
        const group = locations.get(loc);
        if (group) group.push(m);
        else locations.set(loc, [m]);
      }
      return [
        ...lead.map((m) => row(p, m, showAccount)),
        ...[...locations].flatMap(([loc, ms]) => [
          locations.size > 1 && loc && !/[\\/]/.test(loc) ? <p key={`at:${loc}`} className="truncate px-3 pb-1 pt-2 text-2xs text-ink-faint" title={loc}>{loc}</p> : null,
          ...ms.map((m) => row(p, m, showAccount)),
        ]),
      ];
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

  const computers = useStore((st) => st.computers);
  /** A Model Server's group is named for its computer; another local server keeps its own name. */
  const groupName = (f: AccountFamily) => {
    const at = f.providers.length === 1 ? serverOf(f.providers[0]!) : null;
    if (!at) return f.name;
    return 'computerId' in at ? computers.find((c) => c.id === at.computerId)?.name ?? f.name : tx('This computer');
  };
  const moveGroup = (id: string, to: number) => {
    const ids = families.map((f) => f.id);
    const from = ids.indexOf(id);
    // Local stays with local and cloud with cloud.
    if (from < 0 || to < 0 || to >= ids.length || from === to || isLocal(families[from]!) !== isLocal(families[to]!)) return;
    ids.splice(to, 0, ...ids.splice(from, 1));
    setOrder(ids);
    saveGroupOrder(ids);
  };
  // The order of everything that can move. A change of it is a move the list follows.
  const moving = `${families.map((f) => f.id).join('\n')}\n\n${groups.flatMap((g) => (servesLocalModels(g.provider) ? g.models.filter((m) => active(g.provider, m)).map((m) => `${g.provider.id}::${m.id}`) : [])).join('\n')}`;
  const follow = useRowFollow(scroller, moving);

  const isLocal = (f: AccountFamily) => f.providers.some(servesLocalModels);
  const [folded, setFolded] = useState<PickerPart[]>(readFoldedParts);
  // Only a part opened by hand fades in; opening the picker shows it all at once.
  const [unfolded, setUnfolded] = useState<PickerPart | null>(null);
  const fold = (part: PickerPart) => {
    const next = folded.includes(part) ? folded.filter((x) => x !== part) : [...folded, part];
    setUnfolded(next.includes(part) ? null : part);
    setFolded(next);
    saveFoldedParts(next);
  };
  /**
   * Local and Cloud, each under a heading that folds it. The heading stays at
   * the top while its part scrolls, so a long list folds from anywhere. A
   * search looks through both, folded or not.
   */
  const part = (id: PickerPart) => {
    const mine = families.filter((f) => isLocal(f) === (id === 'local'));
    const rows = mine.map((f) => familyGroup(f, visibleProviders));
    if (q || !rows.some(Boolean)) return rows;
    const open = !folded.includes(id);
    const Icon = id === 'local' ? LaptopIcon : CloudIcon;
    const count = groups.filter((g) => servesLocalModels(g.provider) === (id === 'local'));
    const loaded = id === 'local' ? count.reduce((n, g) => n + g.models.filter((m) => active(g.provider, m)).length, 0) : 0;
    const total = count.reduce((n, g) => n + g.models.length, 0);
    const summary = id === 'cloud' ? mine.map(groupName).join(', ')
      : [total === 1 ? tx('1 model') : tx('{n} models', { n: total }), ...(loaded ? [tx('{n} loaded', { n: loaded })] : [])].join(' · ');
    return <section key={id} className="mt-3" aria-label={id === 'local' ? tx('Local models') : tx('Cloud models')} data-model-part={id}>
      <h3 className="sticky top-0 z-10 border-t border-line bg-surface">
        <button type="button" className="quiet-row w-full text-sm" aria-expanded={open} onClick={() => fold(id)} data-model-part-toggle>
          <ChevronIcon className={`size-3.5 shrink-0 text-ink-faint transition-transform duration-(--dur-med) ease-(--ease-out) motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
          <Icon className="size-4 shrink-0 text-ink-soft" aria-hidden="true" />
          <span className="shrink-0 font-semibold text-ink">{id === 'local' ? tx('Local') : tx('Cloud')}</span>
          {!open && <span className="min-w-0 truncate text-2xs text-ink-faint" data-model-part-summary>{summary}</span>}
        </button>
      </h3>
      {open && <div className={unfolded === id ? 'motion-safe:animate-[fade_var(--dur-med)_var(--ease-out)]' : undefined}>{rows}</div>}
    </section>;
  };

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
    const name = groupName(f);
    const at = families.indexOf(f);
    const beside = (to: number) => !!families[to] && isLocal(families[to]) === isLocal(f);
    const canMove = hasPane && !q && (beside(at - 1) || beside(at + 1));
    const server = members.length === 1 && hasPane ? servers.of(members[0]!) : undefined;
    const claudeSwitch = !!shown && shown.kind === 'claude-code' && currentProvider?.kind === 'claude-code' && members.filter((p) => p.kind === 'claude-code').length > 1;
    return (
      <Group key={f.id} as="div" dense role="group" label={name} data-provider-group={f.id} className={dragging === f.id ? 'opacity-50' : ''}
        onDragOver={dragging && dragging !== f.id ? (e) => e.preventDefault() : undefined}
        onDrop={dragging ? (e) => { e.preventDefault(); moveGroup(dragging, at); setDragging(null); } : undefined}>
        <div className="group/head flex min-h-7 min-w-0 items-center gap-2 px-3" style={{ marginBottom: 'var(--q-tight)' }} data-row-key={`group|${f.id}`}
          draggable={canMove || undefined} onDragStart={canMove ? (e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', f.id); setDragging(f.id); } : undefined} onDragEnd={canMove ? () => setDragging(null) : undefined}>
          {canMove && <GripIcon className="-ml-3 size-3 shrink-0 cursor-grab text-ink-faint opacity-0 group-hover/head:opacity-100" aria-hidden="true" />}
          <h4 className={`min-w-0 shrink-0 truncate text-xs font-semibold text-ink ${canMove ? '-ml-2' : ''}`.trim()}><span data-provider-heading>{name}</span></h4>
          {metaText && <span className="min-w-0 truncate text-xs text-ink-faint" data-group-meta><span data-account-email title={metaText}>{metaText}</span></span>}
          {canMove && <span className="ml-auto flex shrink-0 opacity-0 group-hover/head:opacity-100 group-focus-within/head:opacity-100 touch:opacity-100">
            {([['up', at - 1, tx('Move {name} up', { name })], ['down', at + 1, tx('Move {name} down', { name })]] as const).map(([way, to, label]) => <button key={way} type="button" data-row-control={way}
              className="inline-flex size-6 touch:size-11 items-center justify-center rounded-md text-ink-faint hover:text-ink aria-disabled:opacity-40" aria-label={label} title={label} aria-disabled={!beside(to) || undefined}
              onClick={() => { follow(`group|${f.id}`, way); moveGroup(f.id, to); }}><ArrowUpIcon className={`size-3.5 ${way === 'down' ? 'rotate-180' : ''}`} aria-hidden="true" /></button>)}
          </span>}
        </div>
        {!!server?.pools.length && !q && <div className="flex flex-wrap gap-x-4 gap-y-1 px-3 pb-1" data-group-memory>{server.pools.map((pool) => {
          const pct = Math.min(100, Math.round((pool.usedBytes / pool.totalBytes) * 100));
          return <span key={pool.key} className="flex min-w-44 flex-1 items-center gap-2 text-2xs tabular-nums text-ink-faint">
            <span>{pool.label}</span>
            <span role="meter" aria-label={tx('{pool} in use', { pool: pool.label })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="h-1 min-w-6 flex-1 overflow-hidden rounded-full bg-surface-2"><span className="block h-full rounded-full transition-[width] duration-(--dur-slow) ease-(--ease-out)" style={{ width: `${pct}%`, background: pct >= 90 ? 'var(--warning)' : 'var(--accent)' }} /></span>
            <span className="shrink-0">{tx('{used} of {total}', { used: formatBytes(pool.usedBytes), total: formatBytes(pool.totalBytes) })}</span>
          </span>;
        })}</div>}
        {several && !q && (
          <div className="px-1 pb-1" data-account-switcher>
            <QuietTabs
              label={tx('{name} account', { name: f.name })}
              role="radiogroup"
              value={shown!.id}
              onChange={(id) => { const p = members.find((x) => x.id === id); if (p) chooseAccount(f, p); }}
              items={members.map((p) => ({
                value: p.id,
                label: (() => {
                  // The session window, which runs out first, under each account: who has room is visible before switching.
                  const windows = limitsOf(p)?.windows.filter((w) => Number.isFinite(w.usedPercent)) ?? [];
                  const session = windows.find((w) => w.scope === 'session') ?? windows[0];
                  if (!session) return idOf(p).name;
                  const used = Math.max(0, Math.min(100, session.usedPercent));
                  return <span className="flex min-w-0 flex-col gap-1"><span className="min-w-0 truncate">{idOf(p).name}</span>
                    <span className="h-0.5 w-full min-w-12 overflow-hidden rounded-full bg-surface-2" title={tx('{window}: {n}% used', { window: session.label, n: Math.round(session.usedPercent) })} data-account-usage>
                      <span className="block h-full rounded-full" style={{ width: `${used}%`, background: session.status === 'rate_limited' ? 'var(--danger)' : session.status === 'warning' ? 'var(--warning)' : 'var(--accent)' }} /></span></span>;
                })(),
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

  const pinnedGroup = (label: string, entries: { provider: ProviderConfig; model: ModelInfo }[], section: string) => {
    const list = entries.filter((s) => `${s.provider.id}::${s.model.id}` !== defaultKey);
    if (!list.length || q) return null;
    return <Group as="div" dense title={<span className="text-xs font-medium text-ink-soft">{label}</span>}>{list.map((s) => row(s.provider, s.model, 'family', section))}</Group>;
  };

  const catalog = (): FusionCatalog => providers.map((p) => ({ provider: p, models: modelsOf(p.id) }));
  const automatic = fusionActive || modelId === AUTO_MODEL_ID;

  /** The details beside the list, or in its place on a narrow window. */
  const pane = () => {
    if (!shownKey) return null;
    const close = () => { setLook(null); if (!narrow && always) { setAlways(false); saveAlwaysDetails(false); } };
    if (shownKey === AUTO_KEY) return fusionShown ? <ModelPane name={tx('Automatic')} back={narrow} onClose={close}><div className="-mx-4" data-model-fusion="column">{fusion!(catalog(), pending)}</div>{currentKey === AUTO_KEY && footer}</ModelPane> : null;
    const p = providers.find((x) => shownKey.startsWith(`${x.id}::`) && modelsOf(x.id).some((m) => `${x.id}::${m.id}` === shownKey));
    const m = p && modelsOf(p.id).find((x) => `${p.id}::${x.id}` === shownKey);
    if (!p || !m) return null;
    const local = servesLocalModels(p);
    const name = modelRowLabel(m, local).name;
    const selected = p.id === providerId && modelId === m.id;
    const plan = p.kind === 'claude-code' ? idOf(p).plan : undefined;
    const now = Date.now();
    const availability = availabilityOf(p, m);
    const onCredits = availability.reason === 'rate-limited' && claudeSpentRunsOnCredits({ modelId: m.id, subscriptionType: plan, limits: limitsOf(p), now });
    const blocked = availability.status === 'blocked' && !onCredits;
    const use = selected
      ? <span className="inline-flex min-h-7 items-center gap-1 text-xs text-accent" data-pane-in-use><CheckIcon className="size-3.5" aria-hidden="true" />{tx('In use in this chat')}</span>
      : <button type="button" className="btn btn-primary" disabled={blocked} onClick={() => pick(p.id, m.id)} data-pane-use>{tx('Use in this chat')}</button>;
    const at = serverOf(p);
    const state = servers.stateOf(p, m.id, m.loaded);
    const server = servers.of(p);
    const progress = server?.loading.get(m.id);
    const family = familyOfProvider(p);
    const where = family ? groupName(family) : p.label;
    const acting = () => {
      // From here the row may be anywhere in the list: whichever copy is in view stays put.
      const seen = [...(scroller.current?.querySelectorAll<HTMLElement>('[data-row-key]') ?? [])].filter((el) => el.dataset.rowKey!.endsWith(`|${shownKey}`));
      const mine = seen.find((el) => el.dataset.rowKey!.startsWith('list|')) ?? seen[0];
      if (mine) follow(mine.dataset.rowKey!);
    };
    const chatEffort = selected ? footer : null;
    return <ModelPane key={shownKey} name={name} back={narrow} onClose={close} starred={favSet.has(shownKey)} isDefault={shownKey === defaultKey}
      onStar={() => void toggleFavorite(shownKey)} onDefault={() => void makeDefault(p.id, m.id)} loaded={local ? state === 'loaded' || state === 'unloading' : undefined}
      sub={!local ? nameOf(p) : state === 'loaded' ? tx('Loaded · {name}', { name: where }) : state === 'loading' ? tx('Loading · {name}', { name: where }) : state === 'unloading' ? tx('Unloading · {name}', { name: where }) : tx('Not loaded · {name}', { name: where })}>
      {at?.id === 'here' ? <React.Suspense fallback={<p role="status" className="text-xs text-ink-faint">{tx('Loading…')}</p>}>
        <LocalModelPanel key={m.id} id={m.id} use={use} state={state} progress={progress} server={server}
          others={[...(server?.resident.values() ?? [])].filter((x) => x.id !== m.id).map((x) => ({ id: x.id, name: modelRowLabel(modelsOf(p.id).find((y) => y.id === x.id) ?? { id: x.id, name: x.id }, true).name, bytes: x.vramBytes ?? x.sizeBytes ?? 0 }))}
          onLoad={(params) => { acting(); return servers.load(p, m.id, params); }} onUnload={() => { acting(); void servers.unload(p, m.id); }}
          onUnloadOther={(other) => servers.unload(p, other)} onChanged={() => void refreshList(p.id)} onSaved={setSaved} onGone={() => { setLook(null); void refreshList(p.id); }} />
      </React.Suspense>
        : local ? <OtherLocalPanel model={m} use={use} state={state} progress={progress} server={server} canLoad={servers.canLoad(p)} locked={!!server?.locked}
          computer={at && 'computerId' in at ? where : undefined}
          onLoad={() => { acting(); void servers.load(p, m.id); }} onUnload={() => { acting(); void servers.unload(p, m.id); }}
          onManage={at && 'computerId' in at && managesModels(computers.find((c) => c.id === at.computerId)) ? () => { useStore.getState().openComputerModels(at.computerId); setOpen(false); } : undefined}
          onDelete={own && p.id === `@${own.id}:${ENGINE_PROVIDER_ID}` ? () => void deleteAway(m.id).catch(refused) : undefined} />
        : <CloudModelPanel provider={p} model={m} use={use} blocked={blocked ? availability.detail ?? blockLabel(availability) : undefined}
          planNote={plan ? (onCredits ? tx('Uses usage credits') : claudePlanNote(m.id, plan, now)?.detail) : undefined}
          effort={chatEffort} limits={limitsOf(p)} answered={answered.has(limitsKeyFor(p) ?? '')} hasLimits={!!limitsKeyFor(p)} />}
      {local && chatEffort && <div className="-mx-2 pt-3">{chatEffort}</div>}
    </ModelPane>;
  };

  // Built only while it shows: every chat has a picker, and a closed one drew its whole list on each render (#1998).
  const popup = () => {
    const searching = !!q;
    const bothKinds = providers.some((p) => servesLocalModels(p)) && providers.some((p) => !servesLocalModels(p));
    const details = pane();
    const listShown = !(narrow && details);
    const effortInPane = !!details && shownKey === currentKey;
    const list = (
      <div className={`flex min-h-0 min-w-0 flex-col ${details && !narrow ? 'shrink-0' : 'flex-1'}`} style={details && !narrow ? { width: LIST_WIDTH - 8 } : undefined} data-model-list>
        {(expanded || searching || total > 1 || hasPane) && (
          <div className="mb-2 flex shrink-0 items-center gap-2 px-1">
            <input
              className="quiet-field min-w-0 flex-1 text-xs"
              placeholder={tx('Search models')}
              value={query}
              autoFocus={!expanded}
              aria-label={tx('Filter models')}
              onChange={(e) => setQuery(e.target.value)}
            />
            {hasPane && <button type="button" className="btn btn-ghost shrink-0 px-2! text-xs" title={tx('Find a new model')} onClick={() => { setOpen(false); useStore.getState().setView('modelserver'); }} data-add-model>
              <PlusIcon className="mr-1 size-3.5" aria-hidden="true" />{tx('Add model')}</button>}
          </div>
        )}
        {searching && bothKinds && <div role="group" aria-label={tx('Model source')} className="flex shrink-0 items-center gap-1 px-1 pb-2" data-model-source>
          {([
            ['all', msg('All'), msg('All models'), GridIcon], ['local', msg('Local'), msg('Local models'), LaptopIcon], ['cloud', msg('Cloud'), msg('Cloud models'), CloudIcon],
          ] as const).map(([value, label, title, Icon]) => (
            <button key={value} type="button" aria-pressed={scope === value} title={tx(title)} onClick={() => setScope(value)} className="quiet-tab items-center">
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{tx(label)}
            </button>
          ))}
        </div>}
        {/* The list keeps its own place when rows move (useRowFollow), so the browser must not. */}
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto scroll-pt-10 overscroll-contain px-1 [overflow-anchor:none]" role="listbox" aria-label={tx('Model')} data-model-scroll>
          {providers.length === 0 && <p className="px-3 py-1 text-2xs text-ink-faint">{tx('No provider configured.')}</p>}
          {providers.length > 0 && groups.length === 0 && (
            <p className="px-3 py-1 text-2xs text-ink-faint">{q ? tx('No models match.') : pending ? tx('Loading models…') : tx('No models available.')}</p>
          )}
          {fusionShown && !searching && <div className={`flex min-w-0 items-center mb-2 rounded-lg pr-3 ${shownKey === AUTO_KEY ? 'bg-accent-soft' : ''}`} data-automatic-row>
            <button type="button" className="quiet-row min-w-0 flex-1" onClick={() => setLook(AUTO_KEY)} aria-label={tx('Automatic: details')}>
              <FusionIcon className={`size-4 shrink-0 ${automatic ? 'text-accent' : 'text-ink-soft'}`} aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className={`block text-xs font-medium ${automatic ? 'text-accent' : 'text-ink'}`}>{tx('Automatic')}{!automatic && <span className="ml-2 font-normal text-2xs text-info">{tx('Recommended')}</span>}</span>
                <span className="block truncate text-2xs text-ink-faint">{next ? tx('Next message: {name}', { name: next.name }) : tx('Nekko picks for each message')}</span>
              </span>
            </button>
            {onAutomatic && <Toggle value={automatic} label={tx('Automatic for this chat')} disabled={!automatic && (pending || !!automaticUnavailable)} onChange={(on) => { onAutomatic(on, catalog()); if (on) setLook(AUTO_KEY); }} />}
          </div>}
          {pinnedGroup(tx('★ Starred'), starred, 'starred')}
          {pinnedGroup(tx('Recent'), recentModels, 'recent')}
          {part('local')}
          {part('cloud')}
          {q && groups.length === 0 && hasPane && <button type="button" className="btn btn-ghost mx-2 text-xs" onClick={() => { setOpen(false); useStore.getState().setView('modelserver'); }}>{tx('Find a new model')}</button>}
        </div>
        {!effortInPane && footer}
      </div>
    );
    return (
      <div ref={popupRef} style={expanded ? undefined : hasPane ? { ...placement, height: placement.maxHeight } : placement}
        className={expanded ? 'flex h-full min-h-0 w-full flex-col text-left' : 'quiet-popover fixed z-50 flex flex-col overflow-hidden overscroll-contain p-2'} data-model-picker data-model-layout={details ? (narrow ? 'details' : 'both') : 'list'}>
        <div className="flex min-h-0 flex-1">
          {listShown && list}
          {details && <div className={`min-h-0 min-w-0 flex-1 motion-safe:animate-[fade_var(--dur-med)_var(--ease-out)] ${narrow ? '' : 'ml-2'}`} style={narrow ? undefined : { borderLeft: '1px solid var(--line)' }}>{details}</div>}
        </div>
        {hasPane && <div className="flex shrink-0 items-center gap-2 px-2 pt-2" data-model-foot>
          {saved ? <span className="inline-flex items-center gap-1 text-2xs text-ink-faint" role="status"><CheckIcon className="size-3 text-success" aria-hidden="true" />{tx('Changes applied')}</span>
            : <span className="text-2xs text-danger-text" role="alert">{tx('The last change was not saved.')}</span>}
          <span className="flex-1" />
          {!narrow && <label className="inline-flex cursor-pointer items-center gap-2 text-2xs text-ink-soft">{tx('Always show details')}
            <input type="checkbox" role="switch" className="quiet-switch" checked={always} onChange={(e) => { const on = e.target.checked; setAlways(on); saveAlwaysDetails(on); if (!on) setLook(null); }} /></label>}
          <button type="button" className="btn btn-ghost px-2! text-xs" onClick={() => setOpen(false)}>{tx('Close')}</button>
        </div>}
      </div>
    );
  };

  return (
    // min-w-20: squeezed by a phone-width strip, the chip used to wrap its name one letter per line.
    <div ref={ref} className={expanded ? 'h-full min-h-0 w-full min-w-0' : 'relative min-w-20 max-w-[260px]'}>
      {menu && <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}><ContextAction onClick={() => { void makeDefault(menu.pid, menu.mid); setMenu(null); }}>{tx('Set as default')}</ContextAction>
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
