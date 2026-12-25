import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ImportChatsSection } from '../components/ImportChatsSection.js';
import { allowModeChange } from '../components/YoloWarning.js';
import { CHAT_MODE_ICON, GfIcon, GfServerIcon, SettingsIcon } from '../gentleface-icons.js';
import { CHAT_MODE_LABEL, AUTO_ARCHIVE_CHOICES, AUTO_ARCHIVE_DEFAULT_DAYS, autoArchiveDays, DEFAULT_GUARDRAILS, keepSecrets, promptCachingEnabled, RUN_POLICY_OPTIONS, withoutSecrets } from '@nekko-agent/shared';
import type { AppSettings, AutomationRunPolicy, ShellOption, ChatMode, ChatWorktreeInfo, GuardrailRule, GuardrailAction, HookEvent, HookRule, McpServerStatus, SandboxMode, TerminalRenderer, UpdateCheckSettings } from '@nekko-agent/shared';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../store.js';
import { PromptProfilesSettings } from '../components/PromptProfilesSettings.js';
import { QuietTabs, StatusDot } from '../components/primitives/index.js';
import { UpdateProgress, useUpdater } from '../components/UpdateBanner.js';
import { openWhatsNew } from '../whatsNew.js';
import { hasNotices, OpenSourceLicenses } from '../components/OpenSourceLicenses.js';
import { themeName, ThemeLine } from '../components/ThemeGallery.js';
import { pixelWaveFor } from '../components/PixelWaveBackground.js';
import { DEFAULT_SPEC_METHODOLOGY, SPEC_METHODOLOGIES, ORCHESTRATION_CHOICES, DEFAULT_ORCHESTRATION, MAX_OUTPUT_TOKENS_RANGE, clampMaxOutputTokens, updateChecks, DEFAULT_TURN_WRAPPER } from '@nekko-agent/shared';
import { ArchiveIcon, BellIcon, BoltIcon, BranchIcon, ChatIcon, CodeIcon, DocTextIcon, DownloadIcon, GlobeIcon, HandIcon, LaptopIcon, LayoutIcon, LockIcon, MoonIcon, PanelLeftIcon, PhoneIcon, PhotoIcon, PlugIcon, RepeatIcon, RobotIcon, RouteIcon, ShieldCheckIcon, ShieldIcon, SlidersIcon, SparkleIcon, SunIcon, TerminalIcon, TrashIcon, UserIcon, WaveformIcon, WorktreeIcon, WrenchIcon } from '../icons.js';
import { VoiceSettings } from '../components/VoiceSettings.js';
import { VoicePacksSection } from '../components/VoicePacks.js';
import { RemoteAccess } from '../components/RemoteAccess.js';
import { ComputersSection } from '../components/ComputersSection.js';
import { SecuritySettings } from '../components/security/SecuritySettings.js';
import { AccountPage } from '../components/account/AccountPage.js';
import { goToSettingsPanel, isPanelPage, openSettingsPanel, settingsPageOf } from '../components/settingsPanels.js';
import { SearchingSettings, SettingsPageId, SettingsPanel, useSettingsPanelOpen } from '../components/SettingsPanel.js';
import { ConnectionsSettings } from '../components/ConnectionsSettings.js';
import { saveSettings, SETTINGS_TARGET_EVENT, takeSettingsTarget } from '../settingsIndex.js';
import { DeveloperSettings } from '../components/developer/DeveloperSettings.js';
import { DelegationRouteSettings } from '../components/DelegationRouteSettings.js';
import { PictureModelSettings } from '../components/PictureModelSettings.js';
import { useT } from '../i18n.js';
import { LanguagePicker } from '../components/LanguagePicker.js';
import { loadWallState, saveWallState, toWallSetting } from '../commandWall.js';
import { hasAppChrome } from '../chrome.js';
import { ServiceLoadState } from '../components/ServiceLoadState.js';
import { ServiceManagement } from '../components/ServiceManagement.js';
import { ErrorBoundary } from '../components/ErrorBoundary.js';
import { SettingsSearch } from '../components/SettingsSearch.js';
import { WorkflowSetting } from '../components/WorkflowPicker.js';
import { AgentsBreadcrumb } from '../components/AgentsBreadcrumb.js';
import { ProjectManagementToggles, PullRequestToggles } from '../components/WorkTrackingToggles.js';
import { WallLayoutSettings } from './WallLayoutSettings.js';
import { AccessibilitySection, AnimationsSection, DesktopBehaviorSection, FunSection } from './DesktopBehaviorSections.js';
import { SidebarSettings } from './SidebarSettings.js';
import { formatBytes } from '../components/StorageSettings.js';
import { SETTINGS_PAGE_EVENT, openSettingsPage, takePendingSettingsPage } from '../settingsPage.js';
import { usePluginConnectors, usePluginHooks } from '../components/pluginConnectors.js';
import { DeleteEverythingDialog, startFresh, wipeEverything } from '../components/DeleteEverythingDialog.js';
import { PLAN_DISPLAYS, type PlanDisplay } from '../planDisplay.js';
import { StyleSection } from './StyleSection.js';
import { WhatShowsSettings } from '../components/WhatShowsSettings.js';
import { WorkingStepsChoice } from '../components/WorkingStepsSetting.js';
import { OpenNewAgentsSettings } from '../components/ScreensControl.js';
import { useAgentsView } from '../agentsView.js';
import { forwardWheelToContent } from '../railWheel.js';
import { AgentServerSection } from '../components/server/AgentServerSection.js';
import { YourLookSection } from '../components/YourLookSection.js';
import { EditLayoutSection } from '../components/EditLayoutSection.js';
import { LayoutSection } from '../components/LayoutSection.js';
import { ComposerStyleSection } from '../components/ComposerStyleSection.js';
import { ChoiceList, SettingRow, SettingsLabel, SettingsSection } from '../components/SettingsSection.js';
import { RowsSkeleton } from '../components/Skeleton.js';
import { ConnectorAccountsSettings } from '../components/ConnectorAccountsSettings.js';
import { msg, tx, useTexts } from '../texts.js';

const SANDBOX_OPTS: Array<{ value: SandboxMode; label: string; desc: string }> = [
  {
    value: 'workspace-jail',
    label: 'Workspace jail',
    desc: 'Chats reach only their own folders. Outside paths ask first; No restrictions mode refuses them instead.',
  },
  { value: 'ask-everything', label: 'Ask everything', desc: 'Every write or command asks for approval.' },
  { value: 'docker', label: 'Docker', desc: 'Run shell commands inside a container if Docker is present.' },
  {
    value: 'off',
    label: 'Off',
    desc: 'Outside paths ask first, except in No restrictions mode, which has no folder limit (power users).',
  },
];

const ACTION_TEXT: Record<GuardrailAction, string> = { allow: 'text-success-text', ask: 'text-warning-text', deny: 'text-danger-text' };

const CHAT_MODES: Array<{ value: ChatMode; label: string; desc: string }> = [
  { value: 'ask', label: CHAT_MODE_LABEL.ask, desc: 'Confirm every file write and command before it runs.' },
  { value: 'guardrails', label: CHAT_MODE_LABEL.guardrails, desc: 'Edit files and run read-only commands (ls, cat, rg, git status) freely; ask before any other command.' },
  { value: 'yolo', label: CHAT_MODE_LABEL.yolo, desc: 'Run everything without confirming (deny rules still block).' },
];

/**
 * You first: Account holds your plan, sync, fleet, server, profiles, storage and
 * privacy (components/account/AccountPage.tsx). The rest sit under two rail
 * labels: how Nekko Agent works, then privacy and the devices it reaches, with
 * Developer last. Each is a page of panels that fold (decision 0196).
 */
export const SETTINGS_GROUPS = [
  { id: 'account', label: msg('Account'), icon: UserIcon },
  { id: 'general', label: msg('General'), icon: SunIcon, section: msg('Nekko Agent') },
  { id: 'customize', label: msg('Look and layout'), icon: SlidersIcon, section: msg('Nekko Agent') },
  { id: 'agents', label: msg('Agents'), icon: RobotIcon, section: msg('Nekko Agent') },
  { id: 'git', label: msg('Git'), icon: ({ className }: { className: string }) => <GfIcon name="git-merge" className={className} />, section: msg('Nekko Agent') },
  { id: 'connectors', label: msg('Connectors and tools'), icon: PlugIcon, section: msg('Nekko Agent') },
  { id: 'safety', label: msg('Safety'), icon: ShieldIcon, section: msg('Privacy and devices') },
  { id: 'phone', label: msg('Phone and computers'), icon: PhoneIcon, section: msg('Privacy and devices') },
  { id: 'system', label: msg('System'), icon: SettingsIcon, section: msg('Privacy and devices') },
  { id: 'developer', label: msg('Developer'), icon: CodeIcon, section: msg('Privacy and devices') },
] as const;
/** The rail label a group sits under, if any (Account has none). */
export const groupSection = (g: (typeof SETTINGS_GROUPS)[number]): string | undefined => ('section' in g ? g.section : undefined);
type SettingsGroupId = (typeof SETTINGS_GROUPS)[number]['id'];
const GROUP_IDS = new Set<string>(SETTINGS_GROUPS.map((g) => g.id));

const GitPullRequestIcon = ({ className }: { className?: string }) => <GfIcon name="git-pull-request" className={className} />;

/** Which group is on screen; `all` while searching, so a search reaches every page. */
const PageContext = createContext<{ active: SettingsGroupId; all: boolean }>({ active: SETTINGS_GROUPS[0].id, all: true });

/** The page you were on, kept for the next time Settings opens. */
let lastPage: SettingsGroupId = SETTINGS_GROUPS[0].id;

function SettingsGroup({ id, label, children }: { id: SettingsGroupId; label?: string; children: React.ReactNode }) {
  const page = useContext(PageContext);
  const title = label ?? tx(SETTINGS_GROUPS.find((g) => g.id === id)!.label);
  // Every group stays mounted, only hidden: deep links, anchors and search find it by id.
  return (
    <div id={`settings-${id}`} data-settings-group={id} className="settings-group" aria-labelledby={`settings-${id}-title`} role="region" hidden={!page.all && page.active !== id}>
      <h2 id={`settings-${id}-title`} className="settings-group-title">{title}</h2>
      <SettingsPageId.Provider value={id}>{children}</SettingsPageId.Provider>
    </div>
  );
}

/** While searching (every group shown): the group whose top has passed the top of the scroller, or the last one at the bottom. */
export function activeGroup(scroller: HTMLElement): SettingsGroupId {
  const groups = [...scroller.querySelectorAll<HTMLElement>('[data-settings-group]')];
  if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) return (groups.at(-1)?.dataset.settingsGroup ?? SETTINGS_GROUPS[0].id) as SettingsGroupId;
  const top = scroller.getBoundingClientRect().top + 24;
  let cur: string = groups[0]?.dataset.settingsGroup ?? SETTINGS_GROUPS[0].id;
  for (const g of groups) if (g.getBoundingClientRect().top <= top) cur = g.dataset.settingsGroup!;
  return cur as SettingsGroupId;
}

export function SettingsView() {
  useTexts();
  const { applyTheme, onboardingOpen, wavePreset, settings, settingsError, refreshSettings } = useStore(useShallow((s) => ({ applyTheme: s.applyTheme, onboardingOpen: s.onboardingOpen, wavePreset: s.resolvedPreset, settings: s.settings, settingsError: s.settingsError, refreshSettings: s.refreshSettings })));
  const tr = useT();
  const agentsView = useAgentsView();
  const prevOnboardingOpen = useRef(onboardingOpen);
  const pageRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [active, setActiveState] = useState<SettingsGroupId>(() => {
    const asked = takePendingSettingsPage();
    const page = asked && settingsPageOf(asked);
    if (asked && isPanelPage(asked)) openSettingsPanel(asked);
    if (page && GROUP_IDS.has(page)) lastPage = page as SettingsGroupId;
    return lastPage;
  });
  const setActive = (id: SettingsGroupId) => {
    lastPage = id;
    setActiveState(id);
    if (pageRef.current) pageRef.current.style.minHeight = ''; // keepInPlace's spare height is for the page you left.
  };
  const [searching, setSearching] = useState(false);
  const goTo = (id: SettingsGroupId) => {
    setActive(id);
    const scroller = scrollRef.current;
    if (!scroller) return;
    // While searching every page is shown, so jump to the group; otherwise its page starts at the top.
    if (searching) document.getElementById(`settings-${id}`)?.scrollIntoView({ block: 'start' });
    else scroller.scrollTop = 0;
  };
  /** Any page by id, including the ones that are panels now (Storage, Connections). */
  const openPage = (id: string) => {
    const page = settingsPageOf(id);
    if (!GROUP_IDS.has(page)) return;
    goTo(page as SettingsGroupId);
    if (isPanelPage(id)) goToSettingsPanel(id);
  };
  useEffect(() => {
    const onPage = (e: Event) => { const id = (e as CustomEvent<string>).detail; takePendingSettingsPage(); openPage(id); };
    window.addEventListener(SETTINGS_PAGE_EVENT, onPage);
    return () => window.removeEventListener(SETTINGS_PAGE_EVENT, onPage);
  });
  /** Show the page holding `el` (a section, row or group) and bring `el` into view. */
  const showElement = (el: HTMLElement | null, block: ScrollLogicalPosition = 'start') => {
    const group = el?.closest<HTMLElement>('[data-settings-group]')?.dataset.settingsGroup;
    if (!el || !group || !GROUP_IDS.has(group)) return false;
    setActive(group as SettingsGroupId);
    const panel = el.closest<HTMLElement>('[data-settings-panel]')?.dataset.settingsPanel;
    if (panel) openSettingsPanel(panel, group);
    requestAnimationFrame(() => el.scrollIntoView({ block }));
    return true;
  };
  const onSearchOpen = (open: boolean, match: HTMLElement | null) => {
    setSearching(open);
    if (open || !scrollRef.current) return;
    // Closing keeps you where the search took you: that match's page, scrolled to it.
    if (!showElement(match, 'center')) setActive(activeGroup(scrollRef.current));
  };
  const hasSettings = !!settings;
  // openSettingsGroup(): open on the page that holds the target, now or once settings load.
  useEffect(() => {
    if (!hasSettings) return;
    const open = () => {
      const target = takeSettingsTarget();
      if (!target) return;
      // A section's own id works too (`mcp-servers`), for sections without a `settings-` anchor.
      const el = document.getElementById(`settings-${target}`) ?? document.getElementById(target);
      if (!showElement(el)) openPage(target);
    };
    open();
    window.addEventListener(SETTINGS_TARGET_EVENT, open);
    return () => window.removeEventListener(SETTINGS_TARGET_EVENT, open);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasSettings]);
  const reload = useCallback(() => refreshSettings(false), [refreshSettings]);

  useEffect(() => { void reload(); }, [reload]);

  // When the wizard overlay closes, re-read settings so the Settings view
  // behind it reflects any theme/onboarding changes made inside the wizard.
  useEffect(() => {
    if (prevOnboardingOpen.current && !onboardingOpen) {
      void reload();
    }
    prevOnboardingOpen.current = onboardingOpen;
  }, [onboardingOpen, reload]);

  const update = saveSettings;

  /** Reopen the first-run wizard from its first page, keeping the theme and the accepted Terms. */
  const replaySetup = () => useStore.getState().replayOnboarding();

  const updateGuardrail = async (rule: GuardrailRule) => {
    if (!settings) return;
    const guardrails = settings.guardrails.map((g) => (g.id === rule.id ? rule : g));
    update({ guardrails });
  };

  if (!settings) return <ServiceLoadState label="settings" error={settingsError} retry={reload} />;

  // What the closed panels say.
  const archiveDays = autoArchiveDays(settings.autoCompleteAfterDays);
  const hooksOn = (settings.hooks ?? []).filter((h) => h.enabled !== false).length;
  const mcpOn = (settings.mcpServers ?? []).filter((m) => m.enabled).length;

  return (
    <div className="settings-panel" onWheel={(e) => forwardWheelToContent(e, scrollRef.current)}>
      <aside className="settings-rail">
        {!hasAppChrome && <h1 className="view-title">{tr('settings.title')}</h1>}
        <SettingsSearch root={pageRef} onOpenChange={onSearchOpen} />
        <nav aria-label={tx('Settings sections')} className="settings-nav">
          {SETTINGS_GROUPS.map((g, i) => {
            const section = groupSection(g);
            return (
              <React.Fragment key={g.id}>
                {section && section !== (i > 0 ? groupSection(SETTINGS_GROUPS[i - 1]) : undefined) && <div className="settings-nav-label">{tx(section)}</div>}
                <button
                  type="button"
                  className="settings-nav-item"
                  aria-current={active === g.id ? 'page' : undefined}
                  onClick={() => goTo(g.id)}
                >
                  <g.icon className="h-4 w-4 shrink-0" />{g.id === 'general' ? tr('settings.general') : tx(g.label)}
                </button>
              </React.Fragment>
            );
          })}
        </nav>
      </aside>
      <div ref={scrollRef} className="settings-content">
        <PageContext.Provider value={{ active, all: searching }}>
        <SearchingSettings.Provider value={searching}>
        <div ref={pageRef} className="settings-page" data-settings-paged={searching ? undefined : ''} data-presenter-exempt>
          <AgentsBreadcrumb />
          {settingsError && <ServiceLoadState label="settings" error={settingsError} retry={reload} />}
          <div className="min-w-0">
            <SettingsGroup id="account">
              <ErrorBoundary label="Account">
                <AccountPage settings={settings} update={update} active={active === 'account'} goTo={(page) => {
                  // Storage's "See all" is about the worktrees.
                  if (page === 'git') showElement(document.getElementById('settings-worktrees'));
                  else openPage(page);
                }} />
              </ErrorBoundary>
            </SettingsGroup>
            <SettingsGroup id="general" label={tr('settings.general')}>
              <div className="settings-panels">
                <SettingsPanel id="notify" title={tx('Notifications')} Icon={BellIcon} line={settings.desktopNotifications !== false ? tx('On') : tx('Off')} openByDefault>
                  <ErrorBoundary label="Notifications"><NotificationsSection settings={settings} update={update} /></ErrorBoundary>
                </SettingsPanel>
                <SettingsPanel id="chats-files" title={tx('Chats')} Icon={ChatIcon} line={archiveDays ? tx('Archive after {n} days', { n: archiveDays }) : tx('Never archived')}>
                  <SettingsSection id="chats" title={tx('Chats')}>
                    <SettingRow
                      htmlFor="chat-pane-action"
                      title={tx('Chat pane top-right action')}
                      detail={tx('Archive keeps the chat under Archived until you delete it.')}
                      control={
                        <select id="chat-pane-action" className="quiet-field w-auto min-w-[180px] max-w-[280px] py-1" value={settings.chatPaneAction === 'delete' ? 'delete' : 'complete'} onChange={(e) => update({ chatPaneAction: e.target.value === 'delete' ? 'delete' : 'complete' })}>
                          {/* Stored as 'complete' for older builds and the phones; it means Archive. */}
                          <option value="complete">{tx('Archive (default)')}</option>
                          <option value="delete">{tx('Delete')}</option>
                        </select>
                      }
                    />
                    <SettingRow
                      htmlFor="auto-archive-after"
                      title={tx('Archive idle agents after')}
                      detail={tx('Pinned, running, waiting and sub-agent chats are skipped. Restore any from Show archived.')}
                      control={
                        <select id="auto-archive-after" className="quiet-field w-auto min-w-[180px] max-w-[280px] py-1" value={autoArchiveDays(settings.autoCompleteAfterDays)} onChange={(e) => update({ autoCompleteAfterDays: Number(e.target.value) })}>
                          {AUTO_ARCHIVE_CHOICES.map((c) => (
                            <option key={c.days} value={c.days}>{c.label}{c.days === AUTO_ARCHIVE_DEFAULT_DAYS ? ` ${tx('(default)')}` : ''}</option>
                          ))}
                        </select>
                      }
                    />
                    <SettingRow title={tx('Confirm deletions')} control={<Toggle aria-label={tx('Confirm deletions')} on={settings.skipDeleteConfirmation !== true} onChange={(v) => update({ skipDeleteConfirmation: !v })} />} />
                    <SettingRow
                      data-repo-folder
                      title={tx('Repositories folder')}
                      detail={<>{tx('Where a repository added to a chat is cloned when no copy is already on this computer. Repositories already added stay where they are.')}
                        <span className="mt-(--q-tight) block break-all text-ink-soft">{settings.repoCloneDir || tx('Not chosen yet. You are asked the first time a repository needs cloning.')}</span></>}
                      control={<button type="button" className="btn" onClick={async () => { const dir = await window.nekko.pickFolder(); if (dir) update({ repoCloneDir: dir }); }}>
                        {settings.repoCloneDir ? tx('Change…') : tx('Choose…')}
                      </button>}
                    />
                  </SettingsSection>
                </SettingsPanel>
                <SettingsPanel id="window" title={tx('Window and memory')} Icon={LaptopIcon} line={settings.desktopCloseBehavior === 'shutdown' ? tx('Shut down Nekko') : tx('Keep running in tray')}>
                  <ErrorBoundary label="Desktop behavior"><DesktopBehaviorSection settings={settings} update={update} /></ErrorBoundary>
                </SettingsPanel>
                <SettingsPanel id="help" title={tr('settings.languageAndHelp')} Icon={GlobeIcon}>
                  <SettingsSection id="language-and-help" title={tr('settings.languageAndHelp')}>
                    <SettingRow
                      htmlFor="settings-language"
                      title={tr('settings.language')}
                      detail={tr('settings.languageHint')}
                      detailId="settings-language-hint"
                      control={<LanguagePicker id="settings-language" describedBy="settings-language-hint" />}
                    />
                    <SettingRow title={tr('settings.showTips')} control={<Toggle aria-label={tr('settings.showTips')} data-testid="Show tips" on={settings.showTips !== false} onChange={(v) => update({ showTips: v })} />} />
                    <SettingRow
                      title={tr('settings.setupWizard')}
                      detail={tr('settings.setupWizardHint')}
                      control={<button className="btn btn-ghost py-1 text-xs" onClick={() => void replaySetup()}>{tr('settings.replaySetup')}</button>}
                    />
                  </SettingsSection>
                </SettingsPanel>
                <SettingsPanel id="voice" title={tx('Voice')} Icon={WaveformIcon}>
                  <ErrorBoundary label="Voice settings"><VoiceSettings /></ErrorBoundary>
                  <ErrorBoundary label="Voice downloads"><VoicePacksSection /></ErrorBoundary>
                </SettingsPanel>
              </div>
            </SettingsGroup>
            <SettingsGroup id="customize">
              <div className="settings-panels">
                <SettingsPanel id="look-theme" title={tx('Theme and text')} Icon={SunIcon} line={themeName(settings)} openByDefault>
                  <ErrorBoundary label="Appearance"><ThemeLine settings={settings} /></ErrorBoundary>
                  <div id="settings-style">
                    <ErrorBoundary label="Style"><StyleSection settings={settings} update={update} /></ErrorBoundary>
                  </div>
                </SettingsPanel>
                <SettingsPanel id="agents-page" title={tx('Agents page')} Icon={LayoutIcon} line={agentsView === 'tabs' ? tx('Tabs') : tx('Board')}>
                  <ErrorBoundary label="Layout"><LayoutSection /></ErrorBoundary>
                  <SettingsSection id="agents-wall" title={tx('Agents wall')}>
                    <WallLayoutSettings settings={settings} update={update} />
                    <SettingRow
                      title={tx('Auto-add new agents')}
                      detail={tx('Add newly created top-level agents to the wall automatically.')}
                      control={<Toggle aria-label={tx('Auto-add new agents')} on={loadWallState(localStorage, settings.commandWall).autoAdd} onChange={async (v) => {
                        const wall = { ...loadWallState(localStorage, settings.commandWall), autoAdd: v };
                        await update({ commandWall: toWallSetting(wall) });
                        saveWallState(localStorage, wall);
                      }} />}
                    />
                  </SettingsSection>
                  <ErrorBoundary label="Open new agents"><OpenNewAgentsSettings /></ErrorBoundary>
                </SettingsPanel>
                <SettingsPanel id="in-chat" title={tx('In a chat')} Icon={ChatIcon}>
                  <ErrorBoundary label="Message box"><ComposerStyleSection>
                    <SettingRow title={tx('Plan display')} htmlFor="plan-display" detail={tx('Choose how much of the plan appears above the message box.')}
                      control={<select id="plan-display" className="quiet-field" value={settings.planDisplay ?? 'balanced'} onChange={e => update({ planDisplay: e.target.value as PlanDisplay })}>
                        {PLAN_DISPLAYS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                      </select>} />
                  </ComposerStyleSection></ErrorBoundary>
                  <SettingsSection id="working-steps" title={tx('Working steps')} help={tx('The tools and reasoning behind each reply. The status line under the conversation always says what is happening now.')}>
                    <WorkingStepsChoice />
                  </SettingsSection>
                  <ErrorBoundary label="What shows"><WhatShowsSettings /></ErrorBoundary>
                </SettingsPanel>
                <SettingsPanel id="places" title={tx('Sidebar and places')} Icon={PanelLeftIcon}>
                  <ErrorBoundary label="Sidebar"><SidebarSettings settings={settings} update={update} /></ErrorBoundary>
                  <ErrorBoundary label="Edit layout"><EditLayoutSection /></ErrorBoundary>
                </SettingsPanel>
                <SettingsPanel id="motion" title={tx('Motion and fun')} Icon={SparkleIcon}>
                  {/* The old subsection anchors. */}
                  <div id="settings-accessibility"><AccessibilitySection settings={settings} update={update} /></div>
                  <SettingRow
                    title={tx('Background animation')}
                    detailId="background-animation-hint"
                    detail={pixelWaveFor(wavePreset)
                      ? tx('Moving pixel dots only in empty new-agent windows. Turn off for lower power use.')
                      : tx('Pixel dots in empty new-agent windows with Lilac, Lavender and Experimental themes. This theme has none.')}
                    control={<Toggle aria-label={tx('Background animation')} aria-describedby="background-animation-hint" on={settings.backgroundAnimation !== false} onChange={(v) => update({ backgroundAnimation: v })} />}
                  />
                  <div id="settings-animations"><AnimationsSection settings={settings} update={update} /></div>
                  <FunSection settings={settings} update={update} />
                </SettingsPanel>
                <SettingsPanel id="look" title={tx('Your look')} Icon={RepeatIcon}>
                  <ErrorBoundary label="Your look"><YourLookSection /></ErrorBoundary>
                </SettingsPanel>
              </div>
            </SettingsGroup>
            <SettingsGroup id="agents">
              <div className="settings-panels">
                <SettingsPanel id="instructions" title={tx('Your instructions')} Icon={DocTextIcon} line={settings.systemInstructions?.trim() ? tx('Added') : tx('None')} openByDefault>
                  <SystemPromptSection settings={settings} update={update} />
                </SettingsPanel>
                <SettingsPanel id="how-agents-work" title={tx('How agents work')} Icon={RouteIcon}>
                  <WorkflowSetting settings={settings} update={update} />
                  <SettingsSection id="orchestration" title={tx('Orchestration mode')} help={tx('Default for chats. No subagents blocks delegation in all Nekko chats.')}>
                    <ChoiceList
                      label={tx('Orchestration mode')}
                      value={(settings.orchestration ?? DEFAULT_ORCHESTRATION).strategy}
                      onChange={(strategy) => update({ orchestration: { ...(settings.orchestration ?? DEFAULT_ORCHESTRATION), strategy } })}
                      items={ORCHESTRATION_CHOICES.map((st) => ({ value: st.id, label: st.label, detail: st.description }))}
                    />
                    {(settings.orchestration ?? DEFAULT_ORCHESTRATION).strategy !== 'solo' && ([
                      { key: 'maxDepth', label: msg('Max nesting depth'), min: 1, max: 4 },
                      { key: 'maxParallel', label: msg('Parallel sub-agents (advisory)'), min: 1, max: 12 },
                    ] as const).map((f) => {
                      const cur = settings.orchestration ?? DEFAULT_ORCHESTRATION;
                      return (
                        <SettingRow
                          key={f.key}
                          htmlFor={`orchestration-${f.key}`}
                          title={tx(f.label)}
                          control={
                            <input
                              id={`orchestration-${f.key}`}
                              type="number"
                              min={f.min}
                              max={f.max}
                              value={cur[f.key]}
                              onChange={(e) => {
                                const n = Math.max(f.min, Math.min(f.max, Number(e.target.value) || f.min));
                                update({ orchestration: { ...cur, [f.key]: n } });
                              }}
                              className="quiet-field w-20 py-1 tabular-nums"
                            />
                          }
                        />
                      );
                    })}
                  </SettingsSection>
                  <SettingsSection id="spec-driven" title={tx('Spec-driven development')} help={tx('The default workflow for building a spec and tasks from a conversation. Each chat can override it in the Context panel.')}>
                    <ChoiceList
                      label={tx('Spec-driven development')}
                      value={settings.specMethodology ?? DEFAULT_SPEC_METHODOLOGY}
                      onChange={(id) => update({ specMethodology: id })}
                      items={SPEC_METHODOLOGIES.map((m) => ({ value: m.id, label: m.label, detail: m.description }))}
                    />
                  </SettingsSection>
                </SettingsPanel>
                <SettingsPanel id="away" title={tx('While you’re away')} Icon={MoonIcon}>
                  <UnattendedQuestionsSetting settings={settings} update={update} />
                  <InternetRecoverySetting settings={settings} update={update} />
                  <ErrorBoundary label="Automations"><AutomationsSection settings={settings} update={update} /></ErrorBoundary>
                  <ErrorBoundary label="Claude plan features"><ClaudePlanFeaturesSection settings={settings} update={update} /></ErrorBoundary>
                </SettingsPanel>
                <SettingsPanel id="pictures" title={tx('Pictures and delegation')} Icon={PhotoIcon}>
                  <SettingsSection id="agent-pictures" title={tx('Pictures')} help={tx('Agents in chats on this computer can make and edit pictures with its picture models, or with paid cloud models on your OpenRouter account, which ask first.')}><div className="mt-(--q-inline)"><ErrorBoundary label="Pictures"><PictureModelSettings settings={settings} update={update} /></ErrorBoundary></div></SettingsSection>
                  <SettingsSection id="delegation-routes" title={tx('Delegation routes')}><div className="mt-(--q-inline)"><ErrorBoundary label="Delegation routes"><DelegationRouteSettings settings={settings} update={update} /></ErrorBoundary></div></SettingsSection>
                </SettingsPanel>
                <SettingsPanel id="agent-hooks" title={tx('Hooks')} Icon={BoltIcon} line={hooksOn ? tx('{n} on', { n: hooksOn }) : tx('None')}>
                  <ErrorBoundary label="Hooks"><HooksSection settings={settings} update={update} /></ErrorBoundary>
                </SettingsPanel>
                <SettingsPanel id="agents-advanced" title={tx('Advanced')} Icon={SlidersIcon}>
                  <ErrorBoundary label="Agent loop"><AgentLoopSection settings={settings} update={update} /></ErrorBoundary>
                  <PromptWrapperSection settings={settings} update={update} />
                  <ErrorBoundary label="System prompt size"><PromptProfilesSettings settings={settings} update={update} /></ErrorBoundary>
                </SettingsPanel>
              </div>
            </SettingsGroup>
            <SettingsGroup id="git">
              <div className="settings-panels">
                <SettingsPanel id="checkouts" title={tx('Chat checkouts')} Icon={BranchIcon} line={settings.gitManagement?.mode === 'shared' ? tx('Shared project checkout') : tx('Isolated worktree')} openByDefault>
                  <ErrorBoundary label="Git"><GitManagementSection settings={settings} update={update} /></ErrorBoundary>
                </SettingsPanel>
                <WorktreesPanel active={active === 'git' || searching} />
                <SettingsPanel id="issues-prs" title={tx('Issues and pull requests')} Icon={GitPullRequestIcon}>
                  <ErrorBoundary label="Project management"><ProjectManagementSection settings={settings} update={update} /></ErrorBoundary>
                  <ErrorBoundary label="Pull requests"><PullRequestsSection settings={settings} update={update} /></ErrorBoundary>
                </SettingsPanel>
              </div>
            </SettingsGroup>
            <SettingsGroup id="connectors">
              <div className="settings-panels">
                <SettingsPanel id="accounts" title={tx('Accounts')} Icon={PlugIcon} openByDefault>
                  <ErrorBoundary label="Connectors"><ConnectorAccountsSettings active={active === 'connectors'} /></ErrorBoundary>
                </SettingsPanel>
                <SettingsPanel id="mcp" title={tx('MCP servers')} Icon={WrenchIcon} line={mcpOn ? tx('{n} on', { n: mcpOn }) : tx('None')}>
                  <ErrorBoundary label="MCP servers"><McpSection settings={settings} update={update} reload={reload} /></ErrorBoundary>
                </SettingsPanel>
                <SettingsPanel id="server" title={tx('Agent server')} Icon={GfServerIcon}>
                  <ErrorBoundary label="Agent server"><AgentServerSection /></ErrorBoundary>
                </SettingsPanel>
                <SettingsPanel id="shell" title={tx('Terminal')} Icon={TerminalIcon}>
                  <ErrorBoundary label="Terminal"><TerminalSection settings={settings} update={update} /></ErrorBoundary>
                </SettingsPanel>
              </div>
            </SettingsGroup>
            <SettingsGroup id="safety">
              <div className="settings-panels">
                <SettingsPanel id="agents-may" title={tx('What agents may do')} Icon={HandIcon} openByDefault>
                  <SettingsSection id="chat-modes" title={tr('settings.chatModes')} help="How chats run tools. New chats start here; each chat can change it from the composer.">
                    <ChoiceList
                      label={tr('settings.chatModes')}
                      value={settings.defaultChatMode ?? 'guardrails'}
                      onChange={(mode) => void allowModeChange(settings.defaultChatMode, mode).then((ok) => { if (ok) update({ defaultChatMode: mode }); })}
                      items={CHAT_MODES.map((m) => ({ value: m.value, label: m.label, detail: m.desc, icon: React.createElement(CHAT_MODE_ICON[m.value], { className: 'h-3.5 w-3.5' }) }))}
                    />
                    <SettingRow
                      title="Warn before No restrictions"
                      detail="Explain what No restrictions lets through before a chat or the default switches to it."
                      control={<Toggle aria-label="Warn before No restrictions" on={settings.skipYoloWarning !== true} onChange={(v) => update({ skipYoloWarning: !v })} />}
                    />
                  </SettingsSection>
                  <SettingsSection id="sandbox" title={tr('settings.sandbox')} help="How Nekko Agent is allowed to touch your machine.">
                    <ChoiceList
                      label={tr('settings.sandbox')}
                      value={settings.sandboxMode}
                      onChange={(sandboxMode) => update({ sandboxMode })}
                      items={SANDBOX_OPTS.map((o) => ({ value: o.value, label: o.label, detail: o.desc }))}
                    />
                  </SettingsSection>
                </SettingsPanel>
                <SettingsPanel id="rules" title={tx('Guardrails')} Icon={ShieldCheckIcon}>
                  <ErrorBoundary label="Guardrails"><GuardrailsSection settings={settings} update={update} updateGuardrail={updateGuardrail} /></ErrorBoundary>
                </SettingsPanel>
                <SettingsPanel id="security" title={tx('Security')} Icon={LockIcon}>
                  {/* Hardware keys and step-up (SK-4) */}
                  <ErrorBoundary label="Security"><SecuritySettings /></ErrorBoundary>
                </SettingsPanel>
                <SettingsPanel id="connections" title={tx('Connections')} Icon={GlobeIcon} line={settings.connections?.allOff ? tx('All connections off') : tx('On')} attention={settings.connections?.allOff === true}>
                  <ErrorBoundary label="Connections"><ConnectionsSettings settings={settings} update={update} /></ErrorBoundary>
                </SettingsPanel>
              </div>
            </SettingsGroup>
            <SettingsGroup id="phone">
              <div className="settings-panels">
                <SettingsPanel id="remote" title={tx('Remote access')} Icon={PhoneIcon} openByDefault>
                  <ErrorBoundary label="Remote access"><RemoteAccess /></ErrorBoundary>
                </SettingsPanel>
                <SettingsPanel id="computers" title={tx('Computers')} Icon={LaptopIcon}>
                  <ErrorBoundary label="Computers"><ComputersSection /></ErrorBoundary>
                </SettingsPanel>
              </div>
            </SettingsGroup>
            <SettingsGroup id="system">
              <div className="settings-panels">
                <ErrorBoundary label="Updates"><UpdatesPanel settings={settings} update={update} /></ErrorBoundary>
                <SettingsPanel id="service" title={tx('Nekko Agent service')} Icon={GfServerIcon}>
                  <ErrorBoundary label="Nekko Agent service"><ServiceManagement settings={settings} update={update} /></ErrorBoundary>
                </SettingsPanel>
                <SettingsPanel id="backup-import" title={tx('Backup and import')} Icon={ArchiveIcon}>
                  <ErrorBoundary label="Backup"><BackupSection settings={settings} onSettings={(s) => { useStore.setState({ settings: s }); applyTheme(); }} /></ErrorBoundary>
                  <ErrorBoundary label="Import chats"><ImportChatsSection /></ErrorBoundary>
                </SettingsPanel>
                <SettingsPanel id="reset" title={tx('Delete and reset')} Icon={TrashIcon}>
                  <ErrorBoundary label="Delete and reset"><DataSection onSettings={(s) => { useStore.setState({ settings: s }); applyTheme(); }} /></ErrorBoundary>
                </SettingsPanel>
              </div>
            </SettingsGroup>
            <SettingsGroup id="developer">
              <ErrorBoundary label="Developer"><DeveloperSettings settings={settings} /></ErrorBoundary>
            </SettingsGroup>
            <p className="mt-(--q-section) text-center text-2xs text-ink-faint">{tx('Nekko Agent · open source · MIT')}</p>
          </div>
        </div>
        </SearchingSettings.Provider>
        </PageContext.Provider>
      </div>
    </div>
  );
}

/** Settings > Agents > Advanced. Replies have no tool-step limit; the output cap saves on blur/Enter. */
function AgentLoopSection({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  // 0 is "no limit" and shows as an empty field with a "No limit" placeholder.
  const outText = (n: number) => (n > 0 ? String(n) : '');
  const savedOut = clampMaxOutputTokens(settings.maxOutputTokens);
  const [out, setOut] = useState(outText(savedOut));
  useEffect(() => { setOut(outText(clampMaxOutputTokens(settings.maxOutputTokens))); }, [settings.maxOutputTokens]);

  const commitOut = () => {
    const next = clampMaxOutputTokens(Number(out));
    setOut(outText(next));
    if (next !== savedOut) update({ maxOutputTokens: next });
  };

  return (
    <SettingsSection id="agent-loop" title={tx('Agent loop')} help={tx('Agents keep working until the task is finished or you press Stop. Loop detection catches repeated calls and error streaks.')}>
      <SettingRow
        title={tx('Prompt caching')}
        detailId="prompt-caching-hint"
        detail={tx("On by default. Native caching on supported cloud providers and local KV cache reuse where supported. Off stops Nekko's own cache requests; providers may still cache. Local models pick up a change when reloaded.")}
        control={<Toggle on={promptCachingEnabled(settings)} onChange={(v) => update({ promptCaching: v })} aria-label={tx('Prompt caching')} aria-describedby="prompt-caching-hint" />}
      />
      <SettingRow
        title={tx('Output cap per response, local models')}
        detail={tx('No limit by default, so thinking models can finish long plans. Set one only if you want replies to stop at a fixed length; thinking counts towards it. Leave empty for no limit, or {min}–{max}. Cloud providers are never capped.', { min: MAX_OUTPUT_TOKENS_RANGE.min, max: MAX_OUTPUT_TOKENS_RANGE.max.toLocaleString() })}
        control={<input
          type="number"
          className="quiet-field w-[110px] py-1 tabular-nums"
          min={MAX_OUTPUT_TOKENS_RANGE.min}
          max={MAX_OUTPUT_TOKENS_RANGE.max}
          step={256}
          value={out}
          placeholder={tx('No limit')}
          aria-label={tx('Output cap per response')}
          onChange={(e) => setOut(e.target.value)}
          onBlur={commitOut}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        />}
      />
    </SettingsSection>
  );
}

/** How long an agent's question waits for you; saves on blur or Enter. */
function UnattendedQuestionsSetting({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  const savedWait = Math.max(0, Math.round(settings.unattendedQuestionMinutes ?? 0));
  const [wait, setWait] = useState(String(savedWait));
  useEffect(() => { setWait(String(Math.max(0, Math.round(settings.unattendedQuestionMinutes ?? 0)))); }, [settings.unattendedQuestionMinutes]);
  const commitWait = () => {
    const n = Number(wait);
    const next = Number.isFinite(n) ? Math.min(1440, Math.max(0, Math.round(n))) : savedWait;
    setWait(String(next));
    if (next !== savedWait) update({ unattendedQuestionMinutes: next });
  };

  return (
    <SettingRow
      title={tx('Unattended questions: decide after')}
      detail={tx("Minutes an agent's question waits before the agent picks the most reasonable option itself and says so. 0 waits for ever. Approvals of risky commands never time out.")}
      control={<>
        <input
          type="number"
          className="quiet-field w-[90px] py-1 tabular-nums"
          min={0}
          max={1440}
          step={5}
          value={wait}
          aria-label={tx('Unattended questions: decide after minutes')}
          onChange={(e) => setWait(e.target.value)}
          onBlur={commitWait}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        />
        <span className="text-xs text-ink-faint">{tx('min')}</span>
      </>}
    />
  );
}

const HOOK_EVENTS: Array<{ value: HookEvent; label: string; hint: string }> = [
  { value: 'PreToolUse', label: 'Before a tool', hint: 'Exit code 2, or {"decision":"block","reason":"…"} on stdout, blocks the call; the reason goes to the model.' },
  { value: 'PostToolUse', label: 'After a tool', hint: 'Whatever it prints is appended to the tool result for the model.' },
  { value: 'TurnEnd', label: 'When a reply ends', hint: 'Runs when a reply finishes, fails or is stopped. Nothing waits on it.' },
];

/**
 * Lifecycle hooks: a shell command per event, the event as JSON on stdin.
 */
export function HooksSection({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  const hooks = settings.hooks ?? [];
  const fromPlugins = usePluginHooks();
  const save = (next: HookRule[]) => update({ hooks: next });
  const edit = (id: string, patch: Partial<HookRule>) => save(hooks.map((h) => (h.id === id ? { ...h, ...patch } : h)));
  const add = () => save([...hooks, { id: `hook_${Date.now().toString(36)}`, event: 'PreToolUse', matcher: '', command: '', enabled: true }]);
  return (
    <SettingsSection id="hooks" title={tx('Hooks')} help="Your own commands around the agent's actions." actions={<button className="btn btn-ghost py-1 text-xs" onClick={add}>Add hook</button>}>
      <details className="mt-(--q-tight) text-xs text-ink-faint">
        <summary className="w-fit cursor-pointer transition-colors duration-(--dur-fast) hover:text-ink">How hooks run</summary>
        <p className="mt-(--q-tight)">
          Each gets the event as JSON on stdin (event, tool name and input, the result for post-hooks) and runs in the chat's
          workspace with <code>NEKKO_HOOK_EVENT</code> set; the tool name matcher is a regular expression, empty for every tool.
          While a tool hook is on, every tool runs in the host so the hook sees it. A plugin's hooks run from the
          plugin's folder with <code>NEKKO_WORKSPACE</code> set to the chat's, and what they print counts as outside text.
        </p>
      </details>
      <div className="mt-(--q-inline)">
        {hooks.map((h) => {
          const ev = HOOK_EVENTS.find((e) => e.value === h.event) ?? HOOK_EVENTS[0];
          return (
            <div key={h.id} className="mt-(--q-group) first:mt-(--q-inline)" data-quiet-row>
              <div className="flex flex-wrap items-center gap-2">
                <select className="quiet-field max-w-[170px] py-1" value={h.event} aria-label="Hook event" onChange={(e) => edit(h.id, { event: e.target.value as HookEvent })}>
                  {HOOK_EVENTS.map((e) => <option key={e.value} value={e.value}>{e.label}</option>)}
                </select>
                <input className="quiet-field max-w-[150px] py-1 text-xs" placeholder="Name" aria-label="Hook name" defaultValue={h.name ?? ''} onBlur={(e) => edit(h.id, { name: e.target.value.trim() || undefined })} />
                {h.event !== 'TurnEnd' && (
                  <input className="quiet-field max-w-[170px] py-1 font-mono text-xs" placeholder="Tools (regex), empty = all" aria-label="Hook tool matcher" defaultValue={h.matcher ?? ''} onBlur={(e) => edit(h.id, { matcher: e.target.value.trim() })} />
                )}
                <div className="ml-auto flex items-center gap-2">
                  <Toggle aria-label={`Hook ${h.name || 'enabled'}`} on={h.enabled !== false} onChange={(v) => edit(h.id, { enabled: v })} />
                  <button className="btn btn-quiet-danger" aria-label="Remove hook" onClick={() => save(hooks.filter((x) => x.id !== h.id))}>Remove</button>
                </div>
              </div>
              <input className="quiet-field mt-(--q-inline) w-full py-1 font-mono text-xs" placeholder="Command, e.g. node scripts/check-tool.js" aria-label="Hook command" defaultValue={h.command} onBlur={(e) => edit(h.id, { command: e.target.value })} />
              <p className="mt-(--q-tight) text-xs text-ink-faint">{ev.hint}</p>
            </div>
          );
        })}
        {hooks.length === 0 && <p className="py-(--q-inline) text-xs text-ink-faint">No hooks yet.</p>}
      </div>
      {fromPlugins.length > 0 && (
        <div data-plugin-hooks>
          <SettingsLabel>From plugins</SettingsLabel>
          {fromPlugins.map((h) => {
            const ev = HOOK_EVENTS.find((e) => e.value === h.event) ?? HOOK_EVENTS[0];
            const tools = h.event !== 'TurnEnd' && h.matcher?.trim() ? ` · only ${h.matcher.trim()}` : '';
            return (
              <SettingRow
                key={h.id}
                title={h.name || h.command}
                detail={<>From {h.pluginName} · {ev.label}{tools} · <span className="font-mono">{h.command}</span></>}
                control={
                  <button className="btn btn-ghost quiet-row-action py-1 text-xs" onClick={() => useStore.getState().openPlugins('installed')}>
                    Manage
                  </button>
                }
              />
            );
          })}
        </div>
      )}
    </SettingsSection>
  );
}

/**
 * Which renderer terminals use. xterm.js on WebGL is the default because it
 * holds the one-frame budget under heavy output; Ghostty's core is offered as
 * an experiment until its canvas renderer does too.
 */
function TerminalSection({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  const [shells, setShells] = useState<ShellOption[]>([]);
  useEffect(() => { window.nekko.listShells().then(setShells).catch(() => {}); }, []);
  return (
    <SettingsSection id="terminal" title={tx('Terminal')}>
      <SettingRow htmlFor="terminal-shell" title={tx('Default shell')} control={
        <select id="terminal-shell" className="quiet-field w-auto min-w-[180px] max-w-[280px] py-1" aria-label={tx('Default shell')} value={settings.defaultShellPath ?? ''} onChange={(e) => update({ defaultShellPath: e.target.value || undefined })}>
          <option value="">{tx('Auto-detect')}</option>
          {settings.defaultShellPath && !shells.some((shell) => shell.path === settings.defaultShellPath) && <option value={settings.defaultShellPath}>{tx('{path} (unavailable)', { path: settings.defaultShellPath })}</option>}
          {shells.map((shell) => <option key={shell.id} value={shell.path}>{shell.label}</option>)}
        </select>
      } />
      <SettingRow title={tx('Renderer')} detail={tx("xterm.js stays smooth under heavy output. Ghostty uses the Ghostty app's terminal core but can lag on a lot of output.")} control={
        <select
          className="quiet-field w-auto min-w-[180px] max-w-[280px] py-1"
          aria-label={tx('Terminal renderer')}
          value={settings.terminal?.renderer ?? 'xterm'}
          onChange={(e) => update({ terminal: { ...settings.terminal, renderer: e.target.value as TerminalRenderer } })}
        >
          <option value="xterm">{tx('xterm.js')}</option>
          <option value="ghostty">{tx('Ghostty (experimental)')}</option>
        </select>
      } />
    </SettingsSection>
  );
}

function BackupSection({ settings, onSettings }: { settings: AppSettings; onSettings: (s: AppSettings) => void }) {
  const { pushToast, refreshProviders } = useStore(useShallow((s) => ({ pushToast: s.pushToast, refreshProviders: s.refreshProviders })));

  const exportSettings = () => {
    // API keys and tokens stay on this computer, in its keystore.
    const blob = new Blob([JSON.stringify(withoutSecrets(settings), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'nekko-agent-settings.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const importSettings = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json,.json';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('Not a settings object');
        if (!window.confirm('Import these settings? This overwrites your current configuration.')) return;
        const next = await window.nekko.updateSettings(keepSecrets(parsed, settings));
        onSettings(next);
        await refreshProviders();
        pushToast('success', 'Settings imported.');
      } catch (e) {
        pushToast('error', tx('Import failed: {error}', { error: (e as Error).message }));
      }
    };
    input.click();
  };

  return (
    <SettingsSection id="backup" title={tx('Backup & restore')} help={tx("Your configuration as a JSON file, without API keys or tokens: those stay in this computer's keystore. Importing keeps the keys you already have.")}>
      <div className="mt-(--q-inline) flex gap-2">
        <button className="btn btn-ghost py-1 text-xs" onClick={exportSettings}>{tx('Export settings')}</button>
        <button className="btn btn-ghost py-1 text-xs" onClick={importSettings}>{tx('Import settings…')}</button>
      </div>
    </SettingsSection>
  );
}

function DataSection({ onSettings }: { onSettings: (s: AppSettings) => void }) {
  const { refreshSessions, refreshProviders, pushToast } = useStore(
    useShallow((s) => ({
      refreshSessions: s.refreshSessions,
      refreshProviders: s.refreshProviders,
      pushToast: s.pushToast,
    })),
  );
  const [busy, setBusy] = useState(false);
  const [wiping, setWiping] = useState(false);

  const clear = async (scope: 'today' | 'month' | 'all', label: string) => {
    if (!window.confirm(`Delete ${label}? This can't be undone.`)) return;
    setBusy(true);
    const n = await window.nekko.clearSessions(scope);
    await refreshSessions();
    useStore.setState({ activeSessionId: null });
    setBusy(false);
    pushToast('success', `Deleted ${n} chat${n === 1 ? '' : 's'}.`);
  };

  const reset = async () => {
    if (!window.confirm('Reset all settings to defaults? Your providers and preferences will be cleared (chats are kept).')) return;
    setBusy(true);
    const s = await window.nekko.resetSettings();
    onSettings(s);
    await refreshProviders();
    setBusy(false);
    pushToast('success', 'Settings reset to defaults.');
  };

  const wipe = async (models: boolean) => {
    setBusy(true);
    try {
      await wipeEverything(models);
      await startFresh();
    } catch (e) {
      pushToast('error', `Not everything was deleted: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection id="data-privacy" title={tx('Delete and reset')} help="Everything stays on your machine. Clean it up here whenever you want.">
      <SettingRow title="Delete chats" control={
        <div className="flex flex-wrap gap-1">
          <button className="btn btn-ghost py-1 text-xs" disabled={busy} onClick={() => clear('today', "today's chats")}>Today</button>
          <button className="btn btn-ghost py-1 text-xs" disabled={busy} onClick={() => clear('month', "this month's chats")}>This month</button>
          <button className="btn btn-ghost py-1 text-xs" disabled={busy} onClick={() => clear('all', 'all chats')}>All chats</button>
        </div>
      } />
      <SettingRow title="Reset settings to defaults" control={<button className="btn btn-ghost py-1 text-xs" disabled={busy} onClick={reset}>Reset configs</button>} />
      {/* Destructive is words in danger ink until the confirmation dialog (design system). */}
      <SettingRow
        title="Delete everything"
        detail="Chats, to-dos, plugins, settings, sign-ins, keys, tasks, remote access and logs. Downloaded models only if you choose."
        control={<button className="btn btn-quiet-danger" disabled={busy} data-wipe onClick={() => setWiping(true)}>Delete everything</button>}
      />
      {wiping && <DeleteEverythingDialog busy={busy} onCancel={() => setWiping(false)} onConfirm={(models) => void wipe(models)} />}
    </SettingsSection>
  );
}

export function McpSection({
  settings, update, reload,
}: {
  settings: AppSettings;
  update: (patch: Partial<AppSettings>) => void;
  reload: () => Promise<void>;
}) {
  const { pushToast } = useStore(useShallow((s) => ({ pushToast: s.pushToast })));
  const servers = settings.mcpServers ?? [];
  const fromPlugins = usePluginConnectors();
  const [status, setStatus] = useState<McpServerStatus[]>([]);
  const [busy, setBusy] = useState(false);
  const [linking, setLinking] = useState(false);
  // The local Hypergate daemon, if one is running: undefined while probing,
  // null when nothing answered. Lives in the store because the pairing is
  // app-wide (the tab, the palette, and the deep link all read it).
  const hypergate = useStore((s) => s.hypergate);
  const refreshHypergate = useStore((s) => s.refreshHypergate);
  const connectHypergate = useStore((s) => s.connectHypergate);
  const openHypergatePane = useStore((s) => s.openHypergatePane);
  useEffect(() => { void refreshHypergate(); }, [refreshHypergate]);
  // The gateway keeps a fixed id, so "is it connected" is a lookup rather than
  // something to track.
  const connected = servers.some((s) => s.id === 'hypergate');
  /** One click: claim a token, save the entry, connect it, open the tab. */
  const link = async () => {
    setLinking(true);
    if (await connectHypergate(hypergate?.port)) await reload();
    setLinking(false);
  };
  const setServers = (next: typeof servers) => update({ mcpServers: next });
  const add = () =>
    setServers([
      ...servers,
      { id: `m_${Date.now().toString(36)}`, name: 'filesystem', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '.'], enabled: false },
    ]);
  const addUrl = () =>
    setServers([
      ...servers,
      { id: `m_${Date.now().toString(36)}`, name: 'http server', command: '', args: [], url: 'http://localhost:7777/mcp', token: '', enabled: false },
    ]);
  const edit = (id: string, patch: Partial<(typeof servers)[number]>) =>
    setServers(servers.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  const remove = (id: string) => setServers(servers.filter((s) => s.id !== id));
  const connect = async () => {
    setBusy(true);
    try {
      const st = await window.nekko.getMcpStatus();
      setStatus(st);
      const tools = st.reduce((n, s) => n + s.tools.length, 0);
      pushToast('success', `Connected ${st.filter((s) => s.connected).length}/${st.length} server(s), ${tools} tool(s).`);
    } catch (e) {
      pushToast('error', (e as Error).message);
    }
    setBusy(false);
  };
  const stOf = (id: string) => status.find((s) => s.id === id);

  return (
    <SettingsSection
      id="mcp-servers"
      title={tx('MCP servers')}
      help="Extra tools for the agent. Enabled servers' tools are offered in every chat."
      actions={<>
        <button className="btn btn-ghost py-1 text-xs" onClick={connect} disabled={busy || servers.length + fromPlugins.length === 0}>
          {busy ? 'Connecting…' : 'Connect & refresh'}
        </button>
        <button className="btn btn-ghost py-1 text-xs" onClick={add}>+ Add</button>
        <button className="btn btn-ghost py-1 text-xs" onClick={addUrl} title="A streamable-HTTP MCP endpoint (URL + optional bearer token)">+ Add URL</button>
      </>}
    >
      {hypergate && (
        <div className="mt-(--q-group)">
          <div className="flex items-center gap-4">
            {/* min-w-0 so the prose is what gives way when the row narrows;
                without it the buttons are squeezed and their labels wrap. */}
            <div className="min-w-0">
              <p className="text-sm font-medium">
                Hypergate detected{' '}
                <span className="text-xs font-normal text-ink-faint">
                  · v{hypergate.version} · {hypergate.servers} managed server{hypergate.servers === 1 ? '' : 's'} · port {hypergate.port}
                </span>
              </p>
              <p className="mt-(--q-tight) text-xs text-ink-faint">
                {connected
                  ? `Connected${hypergate.agent ? ` as ${hypergate.agent}` : ''}. Every server it manages is one entry here, and its tools are in every chat.`
                  : 'One click registers Nekko Agent with it, adds the gateway below, and opens Hypergate as a tab in this window.'}
              </p>
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-2 whitespace-nowrap">
              {connected && (
                <button className="btn btn-ghost py-1 text-xs" onClick={() => openHypergatePane()}>Open tab</button>
              )}
              <button className="btn btn-primary py-1 text-xs" disabled={linking} onClick={() => void link()}>
                {linking ? 'Connecting…' : connected ? 'Reconnect' : 'Connect Hypergate'}
              </button>
            </div>
          </div>
        </div>
      )}
      {hypergate === null && (
        <div className="mt-(--q-inline) flex items-center gap-2">
          <p className="min-w-0 text-xs text-ink-faint">
            Optional: <span className="font-medium text-ink-soft">Hypergate</span> runs and supervises local MCP servers behind one
            endpoint. Start its daemon and a one-click Connect appears here{connected ? ' (the saved gateway reconnects on its own)' : ''}.
          </p>
          <button
            className="btn btn-ghost ml-auto shrink-0 py-1 text-xs text-accent"
            onClick={() => window.nekko.openPath('https://hypergate.app')}
          >
            Get Hypergate ↗
          </button>
        </div>
      )}
      <div className="mt-(--q-group)">
        {servers.length === 0 && <p className="text-xs text-ink-faint">No MCP servers. Add one (e.g. <code>npx -y @modelcontextprotocol/server-filesystem .</code>).</p>}
        {servers.map((s) => {
          const st = stOf(s.id);
          return (
            <div key={s.id} className="mt-(--q-group) first:mt-0" data-quiet-row>
              <div className="flex items-center gap-2">
                <input className={`quiet-field py-1 text-sm font-medium ${s.enabled ? '' : 'text-ink-faint'}`} style={{ maxWidth: 160 }} aria-label="MCP server name" value={s.name} onChange={(e) => edit(s.id, { name: e.target.value })} />
                <span className="text-xs text-ink-faint">{s.url != null ? 'http' : 'stdio'}</span>
                {st && (
                  <span className={`inline-flex items-center gap-1.5 text-xs ${st.connected ? 'text-ink-soft' : 'text-danger-text'}`} title={st.error}>
                    <StatusDot tone={st.connected ? 'success' : 'danger'} size={7} />
                    {st.connected ? `${st.tools.length} tools` : 'offline'}
                  </span>
                )}
                <div className="ml-auto flex items-center gap-2">
                  <button className="btn btn-quiet-danger" onClick={() => remove(s.id)}>Remove</button>
                  <Toggle aria-label={`MCP server ${s.name}`} on={s.enabled} onChange={(v) => edit(s.id, { enabled: v })} />
                </div>
              </div>
              {s.url != null ? (
                <div className="mt-(--q-inline) flex gap-2">
                  <input className="quiet-field py-1 font-mono text-xs" value={s.url} onChange={(e) => edit(s.id, { url: e.target.value })} placeholder="http://localhost:7777/mcp" />
                  <input className="quiet-field py-1 font-mono text-xs" style={{ maxWidth: 200 }} type="password" value={s.token ?? ''} onChange={(e) => edit(s.id, { token: e.target.value })} placeholder="bearer token (optional)" />
                </div>
              ) : (
                <div className="mt-(--q-inline) flex gap-2">
                  <input className="quiet-field py-1 font-mono text-xs" style={{ maxWidth: 110 }} value={s.command} onChange={(e) => edit(s.id, { command: e.target.value })} placeholder="npx" />
                  <input className="quiet-field py-1 font-mono text-xs" value={s.args.join(' ')} onChange={(e) => edit(s.id, { args: e.target.value.split(/\s+/).filter(Boolean) })} placeholder="-y @modelcontextprotocol/server-filesystem ." />
                </div>
              )}
              {st?.error && <p className="mt-(--q-tight) text-xs text-danger-text">{st.error}</p>}
            </div>
          );
        })}
      </div>
      {fromPlugins.length > 0 && (
        <div data-plugin-connectors>
          <SettingsLabel>From plugins</SettingsLabel>
          {fromPlugins.map((c) => {
            const st = stOf(c.serverId);
            return (
              <SettingRow
                key={c.id}
                title={c.name}
                detail={<>From {c.pluginName} · <span className="font-mono">{c.where}</span></>}
                control={<>
                  {st && (
                    <span className={`inline-flex items-center gap-1.5 text-xs ${st.connected ? 'text-ink-soft' : 'text-danger-text'}`} title={st.error}>
                      <StatusDot tone={st.connected ? 'success' : 'danger'} size={7} />
                      {st.connected ? `${st.tools.length} tools` : 'offline'}
                    </span>
                  )}
                  <button className="btn btn-ghost quiet-row-action py-1 text-xs" onClick={() => useStore.getState().openPlugins('installed')}>
                    Manage
                  </button>
                </>}
              />
            );
          })}
        </div>
      )}
    </SettingsSection>
  );
}

export function ProjectManagementSection({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  return (
    <SettingsSection id="project-management" title={tx('Project management')} help={tx('How agent chats track their work. A change bound for a PR gets an issue first, and the PR links to it.')}>
      <ProjectManagementToggles value={settings.projectManagement} onChange={(projectManagement) => update({ projectManagement })} />
    </SettingsSection>
  );
}

export function PullRequestsSection({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  return (
    <SettingsSection id="pull-requests" title={tx('Pull requests')} help={tx('What goes into the PRs agent chats open. Secrets and unrelated images are never included.')}>
      <PullRequestToggles value={settings.pullRequests} onChange={(pullRequests) => update({ pullRequests })} />
    </SettingsSection>
  );
}

const folderName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/** Worktrees by repository, in the host's order; within one, chat-made before those made outside Nekko. */
export function groupWorktrees(list: ChatWorktreeInfo[]): { sourceRoot: string; label: string; rows: ChatWorktreeInfo[] }[] {
  const groups = new Map<string, { sourceRoot: string; label: string; rows: ChatWorktreeInfo[] }>();
  for (const w of list) {
    const key = w.sourceRoot.replace(/\\/g, '/').toLowerCase();
    const g = groups.get(key) ?? { sourceRoot: w.sourceRoot, label: w.projectName || folderName(w.sourceRoot), rows: [] };
    g.rows.push(w);
    groups.set(key, g);
  }
  return [...groups.values()].map((g) => ({ ...g, rows: [...g.rows.filter((w) => w.madeByChat !== false), ...g.rows.filter((w) => w.madeByChat === false)] }));
}

/** Why Remove is unavailable, in words, or '' when it is. */
export function worktreeBlocked(w: ChatWorktreeInfo): string {
  if (w.locked) return w.lockedReason ? tx('Locked ({reason}). Unlock it with git worktree unlock first.', { reason: w.lockedReason }) : tx('Locked. Unlock it with git worktree unlock first.');
  if (w.running) return tx('Stop the chat first.');
  if (w.dirtyCount) return tx('Has uncommitted changes.');
  return '';
}

export function WorktreeGroups({ worktrees, busy, onRemove }: { worktrees: ChatWorktreeInfo[]; busy: string | null; onRemove: (w: ChatWorktreeInfo) => void }) {
  return (
    <>
      {groupWorktrees(worktrees).map((g, i) => (
        <div key={g.sourceRoot} className={i ? 'mt-(--q-group)' : undefined}>
          <div className="mb-(--q-tight) truncate px-3 text-xs text-ink-faint" title={g.sourceRoot}>{g.label}</div>
          {g.rows.map((w) => {
            const blocked = worktreeBlocked(w);
            const outside = w.madeByChat === false;
            const detail = [
              w.locked && 'locked',
              outside && tx('Made outside Nekko'),
              w.branch ?? 'detached',
              w.dirtyCount ? `${w.dirtyCount} uncommitted` : 'clean',
              w.unmergedCount ? `${w.unmergedCount} unmerged commit${w.unmergedCount === 1 ? '' : 's'}` : 'no new commits',
              w.bytes != null && formatBytes(w.bytes),
            ].filter(Boolean).join(' · ');
            return (
              <div key={w.root} className="quiet-row min-h-(--q-row) justify-between gap-4" data-quiet-row>
                <div className="min-w-0">
                  <div className={`truncate text-sm font-medium${w.locked ? ' text-ink-faint' : ''}`} title={w.root}>
                    {outside ? folderName(w.root) : (w.sessionTitle ?? <span className="text-ink-faint">{tx('Deleted chat')}</span>)}
                    {w.running && <span className="ml-2 text-xs font-normal text-ink-faint">{tx('running')}</span>}
                  </div>
                  <div className="mt-(--q-tight) truncate font-mono text-2xs text-ink-faint" title={w.root}>{detail}</div>
                </div>
                <button className="btn btn-quiet-danger shrink-0" disabled={!!blocked || busy === w.root} title={blocked || tx('Remove this worktree folder')} onClick={() => onRemove(w)}>
                  {busy === w.root ? tx('Removing...') : tx('Remove')}
                </button>
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}

function GitManagementSection({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  return (
    <SettingsSection id="git-management" title={tx('Chat checkouts')} help={tx('Isolated worktrees let chats work in parallel without changing your checkout.')}>
      <SettingRow className="max-sm:flex-col max-sm:items-start max-sm:gap-2" htmlFor="git-mode" title={tx('New chat checkout')} control={
        <select id="git-mode" className="quiet-field w-[260px] py-1" value={settings.gitManagement?.mode ?? 'worktree'} onChange={(e) => update({ gitManagement: { ...settings.gitManagement, mode: e.target.value as 'worktree' | 'shared' } })}>
          <option value="worktree">{tx('Isolated worktree (recommended)')}</option>
          <option value="shared">{tx('Shared project checkout')}</option>
        </select>
      } />
      <SettingRow className="max-sm:flex-col max-sm:items-start max-sm:gap-2" htmlFor="git-baseline" title={tx('Worktree baseline')} detail={tx('Only tracked edits can be copied. Untracked files stay in your checkout.')} control={
        <select id="git-baseline" className="quiet-field w-[260px] py-1" value={settings.gitManagement?.baseline ?? 'head'} onChange={(e) => update({ gitManagement: { ...settings.gitManagement, baseline: e.target.value as 'head' | 'local-changes' } })}>
          <option value="head">{tx('Committed HEAD (recommended)')}</option>
          <option value="local-changes">{tx('HEAD plus tracked local edits')}</option>
        </select>
      } />
      <SettingRow
        title={tx('Remove worktrees after their PR merges')}
        detail={tx('Checked hourly. Worktrees with local changes, untracked files or a running chat are kept.')}
        control={<Toggle aria-label={tx('Remove worktrees after their PR merges')} on={settings.gitManagement?.removeMerged !== false} onChange={(v) => update({ gitManagement: { ...settings.gitManagement, removeMerged: v } })} />}
      />
    </SettingsSection>
  );
}

function WorktreesPanel({ active }: { active: boolean }) {
  const open = useSettingsPanelOpen('worktrees');
  return (
    <SettingsPanel id="worktrees" title={tx('Worktrees')} Icon={WorktreeIcon}>
      {open && active ? <WorktreeList /> : <p className="text-xs text-ink-faint">{tx('Git keeps worktrees with local changes and only deletes merged branches.')}</p>}
    </SettingsPanel>
  );
}

// Settings keeps inactive pages mounted. Scope the scan and its timer to the open list.
function WorktreeList() {
  const [worktrees, setWorktrees] = useState<ChatWorktreeInfo[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((n) => n + 1), []);
  useEffect(() => {
    let current = true;
    window.nekko.listChatWorktrees().then((rows) => {
      if (current) setWorktrees(rows);
    }).catch((e) => {
      if (!current) return;
      setWorktrees([]);
      setMessage(String((e as Error).message ?? e));
    });
    // The host removes merged worktrees in the background; re-read while this is open.
    const t = window.setInterval(refresh, 60_000);
    return () => { current = false; window.clearInterval(t); };
  }, [refresh, revision]);
  const remove = async (w: ChatWorktreeInfo) => {
    setBusy(w.root);
    setMessage(null);
    try {
      const { branchDeleted } = await window.nekko.removeChatWorktree(w.root);
      setMessage(!w.branch
        ? tx('Removed the worktree.')
        : branchDeleted
          ? tx('Removed the worktree and its merged branch {branch}.', { branch: w.branch ?? '' })
          : w.madeByChat === false
            ? tx('Removed the worktree. Branch {branch} was kept because it has commits not on the main checkout.', { branch: w.branch ?? '' })
            : tx('Removed the worktree. Branch {branch} was kept because it has commits not on the main checkout; the chat picks it back up if continued.', { branch: w.branch ?? '' }));
    } catch (e) {
      setMessage(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
      refresh();
    }
  };
  return (
    <div>
      <div className="flex items-center justify-between gap-4">
        <p className="text-xs text-ink-faint">{tx('Git keeps worktrees with local changes and only deletes merged branches.')}</p>
        <button type="button" className="btn btn-ghost text-xs" onClick={refresh}>{tx('Refresh')}</button>
      </div>
      <div className="-mx-3 mt-(--q-inline)">
        {worktrees === null && <RowsSkeleton label={tx('Loading worktrees')} rows={3} />}
        {worktrees?.length === 0 && <p className="px-3 text-xs text-ink-faint">{tx('No worktrees in your projects.')}</p>}
        {worktrees && <WorktreeGroups worktrees={worktrees} busy={busy} onRemove={(w) => void remove(w)} />}
      </div>
      {message && <p role="status" className="mt-(--q-inline) text-xs text-ink-soft">{message}</p>}
    </div>
  );
}

/** Your standing instructions, sent on every turn. */
function SystemPromptSection({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  return (
    <SettingsSection id="customization" title={tx('System prompt')} help={tx('Additional standing instructions for how Nekko should work with you.')}>
      <PromptField label={tx('System prompt')} value={settings.systemInstructions ?? ''} save={(systemInstructions) => update({ systemInstructions })} />
      <p className="mt-(--q-inline) text-xs text-ink-faint">{tx('Sent to the selected provider on every chat turn, so leave secrets out. Edits save when you leave a field.')}</p>
    </SettingsSection>
  );
}

function PromptWrapperSection({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  return (
    <SettingsSection id="turn-wrapper" title={tx('Server prompt wrapper')} help={tx('Applied server-side to each user turn without altering the saved user message. Titles and plans use app tools when available.')}>
      <PromptField label={tx('Server prompt wrapper')} value={settings.turnWrapper ?? DEFAULT_TURN_WRAPPER} save={(turnWrapper) => update({ turnWrapper })} />
      <div className="mt-(--q-inline) flex flex-wrap items-center gap-4">
        <p className="min-w-0 flex-1 text-xs text-ink-faint">{tx('An empty wrapper turns off the extra per-turn instructions.')}</p>
        <button className="btn btn-ghost py-1 text-xs" onClick={() => update({ turnWrapper: DEFAULT_TURN_WRAPPER })}>{tx('Reset wrapper to recommended points')}</button>
      </div>
    </SettingsSection>
  );
}

function PromptField({ label, value, save }: { label: string; value: string; save: (text: string) => void }) {
  return <textarea key={value} aria-label={label} className="quiet-field mt-(--q-inline) min-h-[100px] resize-y text-xs leading-relaxed" defaultValue={value} onBlur={(e) => { if (e.target.value !== value) save(e.target.value); }} />;
}

function GuardrailsSection({
  settings,
  update,
  updateGuardrail,
}: {
  settings: AppSettings;
  update: (patch: Partial<AppSettings>) => void;
  updateGuardrail: (rule: GuardrailRule) => void;
}) {
  const [jsonMode, setJsonMode] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');

  const openJson = () => {
    setDraft(JSON.stringify(settings.guardrails, null, 2));
    setError('');
    setJsonMode(true);
  };

  const defaultById = new Map(DEFAULT_GUARDRAILS.map((r) => [r.id, r]));
  const isChanged = (g: GuardrailRule) => {
    const d = defaultById.get(g.id);
    return !d || d.action !== g.action || d.enabled !== g.enabled || d.pattern !== g.pattern;
  };
  const changedCount =
    settings.guardrails.filter(isChanged).length + DEFAULT_GUARDRAILS.filter((d) => !settings.guardrails.some((g) => g.id === d.id)).length;

  const resetToDefaults = () => {
    update({ guardrails: DEFAULT_GUARDRAILS.map((r) => ({ ...r })) });
    setJsonMode(false);
    setError('');
  };

  const apply = () => {
    try {
      const parsed = JSON.parse(draft) as GuardrailRule[];
      if (!Array.isArray(parsed)) throw new Error('Expected a JSON array of rules.');
      for (const r of parsed) {
        if (!r.id || !r.pattern || !r.action) throw new Error('Each rule needs id, pattern, and action.');
      }
      update({ guardrails: parsed });
      setJsonMode(false);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <SettingsSection
      id="guardrails"
      title={tx('Guardrails')}
      help={<>In {CHAT_MODE_LABEL.guardrails}, only read-only commands run without asking. Allow lets a matching command run too, ask always asks, deny blocks in every mode. The dot marks each rule's default.</>}
      actions={<button className="btn btn-ghost py-1 text-xs" onClick={() => (jsonMode ? setJsonMode(false) : openJson())}>{jsonMode ? 'Visual editor' : 'Edit as JSON'}</button>}
    >

      {jsonMode ? (
        <div className="mt-(--q-group)">
          <textarea
            className="quiet-field min-h-[260px] font-mono text-xs leading-relaxed"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            spellCheck={false}
          />
          {error && <p className="mt-(--q-tight) text-xs text-danger-text">{error}</p>}
          <div className="mt-(--q-inline) flex justify-end gap-2">
            <button className="btn btn-ghost" onClick={() => setJsonMode(false)}>Cancel</button>
            <button className="btn btn-primary" onClick={apply}>Apply</button>
          </div>
        </div>
      ) : (
        <div className="mt-(--q-inline)">
          {settings.guardrails.map((g) => (
            <SettingRow
              key={g.id}
              disabled={!g.enabled}
              title={<span className="inline-flex items-center gap-2">{g.label}<StatusDot tone={g.severity === 'high' ? 'danger' : g.severity === 'medium' ? 'warning' : 'neutral'} size={7} title={`${g.severity ?? 'low'} severity`} /></span>}
              detail={<span className="block truncate">{g.description}</span>}
              control={<>
                {/* Each action in its state's words; the dot marks the rule's default. */}
                <QuietTabs
                  role="radiogroup"
                  label={`${g.label} action`}
                  value={g.action}
                  onChange={(a) => updateGuardrail({ ...g, action: a })}
                  items={(['allow', 'ask', 'deny'] as GuardrailAction[]).map((a) => ({
                    value: a,
                    title: defaultById.get(g.id)?.action === a ? 'Default' : undefined,
                    label: <span className={g.action === a ? ACTION_TEXT[a] : undefined}>{a}</span>,
                    hint: defaultById.get(g.id)?.action === a ? <span aria-label="default" className="inline-block h-1 w-1 rounded-full bg-current align-middle" /> : undefined,
                  }))}
                />
                <Toggle aria-label={g.label} on={g.enabled} onChange={(v) => updateGuardrail({ ...g, enabled: v })} />
              </>}
            />
          ))}
        </div>
      )}

      <div className="mt-(--q-inline) flex items-center justify-between gap-4">
        <p className="text-xs text-ink-faint">
          {changedCount === 0 ? 'Using the default rules.' : `${changedCount} ${changedCount === 1 ? 'rule differs' : 'rules differ'} from the defaults.`}
        </p>
        <button className="btn btn-ghost py-1 text-xs" onClick={resetToDefaults} disabled={changedCount === 0 && settings.guardrails.length === DEFAULT_GUARDRAILS.length}>
          Reset to defaults
        </button>
      </div>
    </SettingsSection>
  );
}

/** Its closed line is the version, or the update waiting for you. */
function UpdatesPanel({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  const { app, info, stage } = useUpdater();
  const waiting = stage === 'available' || stage === 'downloaded';
  return (
    <SettingsPanel id="app-updates" title={tx('Updates')} Icon={DownloadIcon} openByDefault attention={waiting}
      line={waiting ? tx('Update available: v{version}', { version: info?.version ?? '' }) : app ? `v${app.version}` : undefined}>
      <UpdatesSection settings={settings} update={update} />
    </SettingsPanel>
  );
}

export function UpdatesSection({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  const updater = useUpdater();
  const [licensesOpen, setLicensesOpen] = useState(false);
  const { app: info, info: status, stage } = updater;
  const isWeb = info?.edition === 'web';
  const checks = updateChecks(settings);
  const [catalogState, setCatalogState] = useState<'idle' | 'checking' | 'done' | 'failed'>('idle');
  // The app toggle also writes the legacy `autoUpdate` field: the main-process
  // startup check and the first-run prompt still read it.
  const setCheck = (key: Exclude<keyof UpdateCheckSettings, 'channel'>, v: boolean) =>
    update({ updates: { ...settings.updates, [key]: v }, ...(key === 'app' ? { autoUpdate: v } : {}) });
  const runCatalogChecks = async () => {
    setCatalogState('checking');
    try {
      await window.nekko.runUpdateChecks();
      setCatalogState('done');
    } catch {
      setCatalogState('failed');
    }
  };
  const statusText = stage === 'available'
    ? isWeb ? tx('A newer build is ready.') : tx('Update available: v{version}', { version: status?.version ?? '' })
    : stage === 'downloaded'
      ? tx('Ready to install v{version}.', { version: status?.version ?? '' })
      : stage === 'downloading'
        ? tx('Downloading v{version}', { version: status?.version ?? '' })
        : stage === 'installing'
          ? tx('Installing v{version} and restarting.', { version: status?.version ?? '' })
          : stage === 'installed'
            ? tx('Updated to v{version}.', { version: info?.version ?? '' })
            : stage === 'failed'
              ? updater.error ?? tx('Update failed.')
              : status?.state === 'none' && !status.message
                ? tx("You're up to date.")
                : status?.message ?? '';

  return (
    <SettingsSection
      id="updates"
      title={tx('Updates')}
      meta={info ? `Nekko Agent ${info.version} · ${info.edition} edition` : undefined}
      help={<span className="flex gap-3">
        {hasNotices() && <button className="hover:text-ink hover:underline" onClick={() => setLicensesOpen(true)}>{tx('Open-source licenses')}</button>}
        <a className="hover:text-ink hover:underline" href="https://nekkoagent.com/docs/credits" target="_blank" rel="noreferrer">{tx('Credits')}</a>
      </span>}
    >
      {licensesOpen && <OpenSourceLicenses onClose={() => setLicensesOpen(false)} />}
      <SettingRow title={tx('App updates')} detail={tx('Connects to the internet to look for new versions.')} control={<Toggle aria-label={tx('App updates')} on={checks.app} onChange={(v) => void setCheck('app', v)} />} />
      {!isWeb && (
        <SettingRow
          title={tx('Update channel')}
          detail={checks.channel === 'nightly'
            ? tx("Every night's build, signed like a release. Newest features, and sometimes new bugs.")
            : tx('Daily updates after a day on Nightly, when there are changes.')}
          control={<select id="update-channel" className="quiet-field w-auto min-w-[180px] max-w-[280px] py-1" aria-label={tx('Update channel')} value={checks.channel} onChange={(e) => update({ updates: { ...settings.updates, channel: e.target.value === 'nightly' ? 'nightly' : 'stable' } })}>
            <option value="stable">{tx('Stable (daily)')}</option>
            <option value="nightly">{tx('Nightly')}</option>
          </select>}
        />
      )}
      <div className="mt-(--q-tight) flex flex-wrap items-center gap-2">
        <button className="btn btn-ghost py-1 text-xs" onClick={() => void updater.check(true)} disabled={stage === 'checking' || stage === 'downloading' || stage === 'installing'}>
          {stage === 'checking' ? tx('Checking…') : tx('Check now')}
        </button>
        <button className="btn btn-ghost py-1 text-xs" onClick={openWhatsNew} data-testid="settings-whats-new">{tx("What's new")}</button>
        {stage === 'available' && (isWeb ? (
          <button className="btn btn-primary py-1 text-xs" onClick={() => void updater.install()}>{tx('Refresh now')}</button>
        ) : (
          <>
            <button className="btn btn-primary py-1 text-xs" onClick={() => void updater.downloadAndInstall()}>{tx('Download & install')}</button>
            <button className="btn btn-ghost py-1 text-xs" onClick={() => void updater.downloadOnly()}>{tx('Download only')}</button>
            <button className="btn btn-ghost py-1 text-xs" onClick={updater.skip}>{tx('Skip')}</button>
          </>
        ))}
        {stage === 'downloaded' && (
          <>
            <button className="btn btn-primary py-1 text-xs" onClick={() => void updater.install()}>{tx('Install & restart')}</button>
            <button className="btn btn-ghost py-1 text-xs" onClick={updater.skip}>{tx('Skip')}</button>
          </>
        )}
        {stage === 'failed' && <button className="btn btn-ghost py-1 text-xs" onClick={() => void updater.retry()}>{tx('Retry')}</button>}
        {statusText && <span className={`text-xs ${stage === 'failed' ? 'text-danger-text' : 'text-ink-faint'}`} role="status" aria-live="polite">{statusText}</span>}
      </div>
      {(stage === 'downloading' || stage === 'installing') && (
        <div className="mt-(--q-inline) flex max-w-md items-center gap-3">
          <UpdateProgress percent={status?.percent} installing={stage === 'installing'} />
          <span className="min-w-10 text-right text-2xs tabular-nums text-ink-faint">
            {stage === 'downloading' ? `${status?.percent ?? 0}%` : tx('restarting')}
          </span>
        </div>
      )}
      <SettingRow title={tx("Show what's new after updates")} detail={tx('Once for each new release line, such as 0.11.')} control={<Toggle aria-label={tx("Show what's new after updates")} on={checks.whatsNew} onChange={(v) => void setCheck('whatsNew', v)} />} />
      <SettingsLabel>{tx('In the background')}</SettingsLabel>
      <SettingRow title={tx('Provider model lists')} detail={tx("Re-read each provider's catalog so new models appear without an app release.")} control={<Toggle aria-label={tx('Provider model lists')} on={checks.modelLists} onChange={(v) => void setCheck('modelLists', v)} />} />
      <div className="mt-(--q-tight) flex flex-wrap items-center gap-2">
        <button className="btn btn-ghost py-1 text-xs" onClick={() => void runCatalogChecks()} disabled={catalogState === 'checking'}>
          {catalogState === 'checking' ? tx('Refreshing…') : tx('Refresh catalogs now')}
        </button>
        {catalogState === 'done' && <span className="text-xs text-ink-faint" role="status">{tx('Model lists checked.')}</span>}
        {catalogState === 'failed' && <span className="text-xs text-danger-text" role="status">{tx('Refresh failed; try again.')}</span>}
      </div>
    </SettingsSection>
  );
}

/**
 * Settings' call shape (`on`, aria props) for the app's one switch. It wears
 * `.quiet-switch`, the same look as `primitives/Toggle`, so Settings and
 * Automations draw the same slider.
 */
export function Toggle({ on, onChange, ...attrs }: { on: boolean; onChange: (v: boolean) => void; 'data-testid'?: string } & Pick<React.AriaAttributes, 'aria-label' | 'aria-describedby'>) {
  return <button type="button" role="switch" {...attrs} aria-checked={on} className="quiet-switch" onClick={() => onChange(!on)} />;
}

/**
 * When scheduled tasks and workflows may run while you use the computer: the
 * default run policy (each automation can set its own) and how long without
 * input counts as away (`run_policy.rs`).
 */
export function AutomationsSection({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  const minutes = settings.automationIdleMinutes ?? 5;
  // Written on blur or Enter; a value out of range snaps back to the saved one.
  const commit = (input: HTMLInputElement) => {
    const n = Math.round(Number(input.value));
    if (Number.isFinite(n) && n >= 1 && n <= 240) {
      if (n !== minutes) update({ automationIdleMinutes: n });
    } else {
      input.value = String(minutes);
    }
  };
  const policy = settings.automationRunPolicy;
  return (
    <SettingsSection id="automations" data-settings-automations title={tx('Automations')} help={tx('Scheduled tasks on a local model compete with you for its GPU, memory and fans. Each automation can override this in its editor.')}>
      <SettingRow
        title={tx('When automations run')}
        detail={<span data-settings-run-policy-hint>
          {policy
            ? RUN_POLICY_OPTIONS.find((o) => o.id === policy)?.hint
            : tx('On a local model, only when you are away (after 2 hours they run anyway). On a cloud model, on time.')}
        </span>}
        control={<select
          className="quiet-field w-56 shrink-0 py-1"
          aria-label={tx('When automations run')}
          data-settings-run-policy
          value={policy ?? ''}
          onChange={(e) => update({ automationRunPolicy: (e.target.value || null) as AutomationRunPolicy | null })}
        >
          <option value="">{tx('By where the model runs')}</option>
          {RUN_POLICY_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>}
      />
      <SettingRow
        title={tx('Away after')}
        detail={tx('Minutes without keyboard, mouse or touch input, with no chat of yours replying, before you count as away.')}
        control={<span className="flex shrink-0 items-center gap-2 text-xs text-ink-faint">
          <input
            type="number"
            min={1}
            max={240}
            className="quiet-field w-20 py-1 tabular-nums"
            aria-label={tx('Away after, in minutes')}
            data-settings-idle-minutes
            key={minutes}
            defaultValue={minutes}
            onBlur={(e) => commit(e.currentTarget)}
            onKeyDown={(e) => { if (e.key === 'Enter') commit(e.currentTarget); }}
          />
          {tx('minutes')}
        </span>}
      />
    </SettingsSection>
  );
}

export function NotificationsSection({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  return (
    <SettingsSection id="notifications" title={tx('Notifications')}>
      <SettingRow
        title={tx('Desktop notifications')}
        detail={tx('When a chat you are not looking at finishes, fails, or stops to ask you something. Clicking it opens that chat.')}
        control={<Toggle aria-label={tx('Desktop notifications')} on={settings.desktopNotifications !== false} onChange={(v) => update({ desktopNotifications: v })} />}
      />
      {settings.desktopNotifications !== false && (
        <SettingRow
          title={tx('Billing notifications')}
          detail={tx('When a payment fails or a trial is about to end. Emails are always sent. Clicking it opens Settings, Account.')}
          control={<Toggle aria-label={tx('Billing notifications')} on={settings.billingNotifications !== false} onChange={(v) => update({ billingNotifications: v })} />}
        />
      )}
    </SettingsSection>
  );
}

/**
 * For a user who has Anthropic's own permission: turns on the features that
 * are off on a Claude plan until Anthropic approves them (claude-policy.ts).
 * nekkod enforces it (crates/nekkod/src/claude_policy.rs); this only saves it.
 */
export function ClaudePlanFeaturesSection({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  const on = settings.claudePlanFeaturesApproved === true;
  return (
    <SettingsSection
      id="claude-plan-features"
      data-settings-claude-plan
      title="Claude plan features"
      help="On a Claude plan (Pro, Max or Team) through Claude Code, Nekko keeps these off: scheduled tasks and auto-continue, and Nekko's own tools inside a Claude chat. With an Anthropic API key or a cloud account they are always on."
    >
      {/* Plain words rather than a tinted box: the warning ink carries it (design system). */}
      <div role="note" id="claude-plan-features-warning" className="mt-(--q-inline) text-xs" data-settings-claude-plan-warning>
        <p className="font-medium text-warning-text">Only turn this on if Anthropic has approved it for you in writing.</p>
        <p className="mt-(--q-tight) text-ink-soft">
          Anthropic's terms don't allow third-party apps to use these features on a Claude plan without their approval,
          and Anthropic can limit or suspend an account that breaks them, without notice.
          Nekko can't check whether you have approval: turning this on is your decision and your responsibility.
          If you aren't sure, leave it off and use an API key for these features.
        </p>
      </div>
      <SettingRow
        title="Anthropic has approved my use"
        detail={<span data-settings-claude-plan-state>{on ? 'On: these features now run on your Claude plan.' : 'Off: these features need an API key or cloud account.'}</span>}
        control={<Toggle on={on} onChange={(v) => update({ claudePlanFeaturesApproved: v })}
          aria-label="Anthropic has approved my use of Claude plan features" aria-describedby="claude-plan-features-warning" />}
      />
    </SettingsSection>
  );
}

/** Explicit opt-in: unlike ordinary provider retries this can restart a call after an outage. */
export function InternetRecoverySetting({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  return <SettingRow
    id="internet-recovery"
    title="Automatically resume after internet restoration"
    detailId="internet-recovery-hint"
    detail={<>
      Off by default. Continue the same interrupted online model request when this computer reconnects (up to 30 minutes). Additional provider usage may incur charges. Completed tools are not replayed.
      {/* Plain words rather than a tinted box: the warning ink carries it (design system). */}
      <span role="note" className="mt-(--q-tight) block" data-settings-internet-recovery-new-message>
        <span className="font-medium text-warning-text">Claude Agent and agent app chats get a new message.</span>{' '}
        Claude Code and agent apps such as Codex CLI run their own requests, so Nekko can't repeat the one that was cut off: it sends a short message asking the agent to carry on. That is a new request to the provider. Where unattended runs aren't allowed (a Claude plan without Anthropic's approval, or an app on a consumer plan), use Continue in the chat.
      </span>
    </>}
    control={<Toggle on={settings.autoResumeOnInternetRestore === true} onChange={(v) => update({ autoResumeOnInternetRestore: v })}
      aria-label="Automatically resume after internet restoration" aria-describedby="internet-recovery-hint" />}
  />;
}
