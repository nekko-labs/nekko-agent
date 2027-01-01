import { useEffect } from 'react';
import { AUTO_ARCHIVE_CHOICES, autoArchiveDays, telemetryChoice, type AppSettings } from '@nekko-agent/shared';
import { densityOf } from './density.js';
import { languageChoices, languagePatch, supportedLanguage, translate } from './i18n.js';
import { railItemVisible } from './nav-order.js';
import { textScaleOf, useStore } from './store.js';
import { PLAN_DISPLAYS, type PlanDisplay } from './planDisplay.js';
import { TEXT_SCALES } from './textScale.js';
import { msg } from './texts.js';

/** Save a settings patch the way the Settings page does: store, theme, a toast on failure. */
export async function saveSettings(patch: Partial<AppSettings>) {
  try {
    const next = await window.nekko.updateSettings(patch);
    useStore.setState({ settings: next, settingsError: null });
    useStore.getState().applyTheme();
  } catch (e) { useStore.getState().pushToast('error', (e as Error).message); }
}

/**
 * Keep the standing instructions current while a page shows them or the tone
 * inside them: a paired phone may have picked another tone since they were
 * read. Read when the page opens and when the window is come back to.
 */
export function useFreshInstructions() {
  useEffect(() => {
    let gone = false;
    const read = async () => {
      const next = await Promise.resolve().then(() => window.nekko.getSettings()).catch(() => null);
      const { settings } = useStore.getState();
      if (gone || !next || !settings || next.systemInstructions === settings.systemInstructions) return;
      useStore.setState({ settings: { ...settings, systemInstructions: next.systemInstructions } });
    };
    void read();
    window.addEventListener('focus', read);
    return () => { gone = true; window.removeEventListener('focus', read); };
  }, []);
}

/** The in-progress surfaces under Settings > Developer > Experimental. */
export const EXPERIMENTAL_FLAGS = [
  { key: 'resourceQueue', label: 'Developer resource queue', desc: 'Experimental outbound coordinator: register this machine and manually claim prompt jobs in Model Server. No automatic pickup.' },
  { key: 'training', label: 'Model training', desc: 'Show the Training tab: launch and watch data-scientist agent runs.' },
  { key: 'design', label: 'Design board', desc: 'Show the Design tab: sketch or describe a UI and generate live prototypes.' },
  { key: 'profiles', label: 'Profiles', desc: 'Keep Personal, Work and other profiles, each with its own icon and colour, and switch from the sidebar. At the next start each profile gets a folder of its own for its chats, settings and sign-ins, and an agent in one profile is refused the others\' folders.' },
  { key: 'voice', label: 'Voice mode', desc: 'Add Voice beside Chat, Photo and Video in the message box: narration, voice-overs, edits and conversions. Narrate reads text and Markdown aloud with this computer\'s own voices; the other tasks wait for a voice model.' },
  { key: 'memory', label: 'Memory', desc: 'Show the Memory tab: browse and edit global and per-project memory.' },
  { key: 'fleet', label: 'Fleet', desc: 'Show Fleet in the sidebar before this account has a fleet. With a fleet it shows on its own.' },
  { key: 'workflowLoopbackListener', label: 'Scheduled task loopback listener', desc: 'Listen on 127.0.0.1:1441 for inbound scheduled task webhooks (desktop only).' },
] as const;

export type SettingControl =
  | { kind: 'toggle'; get: (s: AppSettings) => boolean; set: (v: boolean, s: AppSettings) => Partial<AppSettings> }
  | { kind: 'select'; options: Array<{ value: string; label: string }>; get: (s: AppSettings) => string; set: (v: string, s: AppSettings) => Partial<AppSettings> };

export interface SettingEntry {
  id: string;
  label: string;
  /** The Settings group (`settings-<group>` on the page) it lives in. */
  group: 'support' | 'general' | 'notifications' | 'customize' | 'agents' | 'safety' | 'git' | 'system' | 'developer';
  /** Extra words people search for that the label does not say. */
  keywords?: string;
  control: SettingControl;
}

const toggle = (get: (s: AppSettings) => boolean, set: (v: boolean, s: AppSettings) => Partial<AppSettings>): SettingControl => ({ kind: 'toggle', get, set });

/**
 * The app-wide switches and choices the command palette can change in place.
 * Per-item controls (each hook, MCP server, guardrail) stay on their page.
 */
export const SETTINGS_INDEX: SettingEntry[] = [
  { id: 'telemetry', label: 'Help improve Nekko Agent', group: 'support', keywords: 'usage crash reports telemetry analytics privacy', control: toggle((s) => s.telemetry?.enabled === true, (v) => ({ telemetry: telemetryChoice(v) })) },
  // Every rail item the person can hide (Settings > Look and layout > Sidebar and places), experimental pages aside.
  ...(['workflows', 'artifacts', 'models', 'code', 'git', 'plugins', 'fleet'] as const).map((key): SettingEntry => ({
    id: `sidebar-${key}`, label: `Show ${translate('en', `nav.${key}`)} in sidebar`, group: 'customize', keywords: 'view nav rail hide',
    control: toggle((s) => railItemVisible(key, s.sidebarViews), (v, s) => ({ sidebarViews: { ...s.sidebarViews, [key]: v } })),
  })),
  { id: 'background-animation', label: 'Background animation', group: 'customize', keywords: 'appearance pixel wave power', control: toggle((s) => s.backgroundAnimation !== false, (v) => ({ backgroundAnimation: v })) },
  { id: 'language', label: 'Language', group: 'general', keywords: 'locale translation', control: { kind: 'select', get options() { return [{ value: '', label: 'System default' }, ...languageChoices().map((l) => ({ value: l.code, label: l.label }))]; }, get: (s) => supportedLanguage(s.language) ?? '', set: (v) => languagePatch(supportedLanguage(v) ?? '') } },
  { id: 'chat-pane-action', label: 'Chat pane top-right action', group: 'general', keywords: 'archive complete delete close x', control: { kind: 'select', options: [{ value: 'complete', label: 'Archive' }, { value: 'delete', label: 'Delete' }], get: (s) => s.chatPaneAction ?? 'complete', set: (v) => ({ chatPaneAction: v === 'delete' ? 'delete' : 'complete' }) } },
  { id: 'auto-archive', label: 'Archive idle agents after', group: 'general', keywords: 'archive complete inactive', control: { kind: 'select', options: AUTO_ARCHIVE_CHOICES.map((c) => ({ value: String(c.days), label: c.label })), get: (s) => String(autoArchiveDays(s.autoCompleteAfterDays)), set: (v) => ({ autoCompleteAfterDays: Number(v) }) } },
  { id: 'tips', label: 'Show tips', group: 'general', control: toggle((s) => s.showTips !== false, (v) => ({ showTips: v })) },
  { id: 'warn-before-yolo', label: 'Warn before No restrictions', group: 'safety', keywords: 'yolo no restrictions warning approvals safety', control: toggle((s) => s.skipYoloWarning !== true, (v) => ({ skipYoloWarning: !v })) },
  { id: 'confirm-deletions', label: 'Confirm deletions', group: 'general', keywords: 'delete prompt', control: toggle((s) => s.skipDeleteConfirmation !== true, (v) => ({ skipDeleteConfirmation: !v })) },
  { id: 'close-behavior', label: 'When I close the window', group: 'general', keywords: 'tray quit shut down desktop behavior', control: { kind: 'select', options: [{ value: 'tray', label: 'Keep running in tray' }, { value: 'shutdown', label: 'Shut down Nekko' }], get: (s) => s.desktopCloseBehavior ?? 'tray', set: (v) => ({ desktopCloseBehavior: v === 'shutdown' ? 'shutdown' : 'tray' }) } },
  { id: 'low-memory', label: 'When memory runs low', group: 'general', keywords: 'ram memory tray close app free unload shut down local models', control: { kind: 'select', options: [{ value: 'ask', label: 'Ask me' }, { value: 'release', label: 'Shut down local models' }, { value: 'ignore', label: 'Do nothing' }], get: (s) => s.lowMemoryAction ?? 'ask', set: (v) => ({ lowMemoryAction: v === 'release' || v === 'ignore' ? v : undefined }) } },
  { id: 'reduce-motion', label: 'Reduce motion', group: 'customize', keywords: 'accessibility animation animations motion still calm vestibular', control: { kind: 'select', options: [{ value: 'system', label: 'Match system' }, { value: 'always', label: 'Always' }], get: (s) => (s.reduceMotion === 'always' ? 'always' : 'system'), set: (v) => ({ reduceMotion: v === 'always' ? 'always' : 'system' }) } },
  { id: 'agent-activity-animation', label: 'Agent activity animation', group: 'customize', keywords: 'animations accessibility motion reduce nekko moving panel', control: toggle((s) => s.agentActivityAnimation !== false, (v) => ({ agentActivityAnimation: v })) },
  { id: 'mascot', label: 'Show Nekko mascot', group: 'customize', keywords: 'fun cat', control: toggle((s) => s.mascotEnabled === true, (v) => ({ mascotEnabled: v })) },
  { id: 'desktop-notifications', label: 'Desktop notifications', group: 'notifications', keywords: 'alerts system', control: toggle((s) => s.desktopNotifications !== false, (v) => ({ desktopNotifications: v })) },
  { id: 'notify-when-needed', label: 'Notify only when I’m needed', group: 'notifications', keywords: 'alerts quiet finished replies fewer', control: toggle((s) => s.notifyWhenNeeded === true, (v) => ({ notifyWhenNeeded: v })) },
  { id: 'density', label: 'Density', group: 'customize', keywords: 'compact comfortable spacing tight rows chats', control: { kind: 'select', options: [{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }], get: densityOf, set: (v) => ({ density: v === 'compact' ? 'compact' : 'comfortable' }) } },
  { id: 'plan-display', label: 'Plan display', group: 'customize', keywords: 'composer hidden restore full balanced rows completed timeline dots', control: { kind: 'select', options: PLAN_DISPLAYS, get: s => s.planDisplay ?? 'balanced', set: v => ({ planDisplay: v as PlanDisplay }) } },
  { id: 'text-size', label: 'Text size', group: 'customize', keywords: 'font scale zoom accessibility bigger larger smaller preview', control: { kind: 'select', options: TEXT_SCALES.map((n) => ({ value: String(n), label: `${n}%` })), get: (s) => String(textScaleOf(s.textScale)), set: (v) => ({ textScale: Number(v) }) } },
  { id: 'internet-recovery', label: 'Automatically resume after internet restoration', group: 'agents', keywords: 'offline reconnect retry', control: toggle((s) => s.autoResumeOnInternetRestore === true, (v) => ({ autoResumeOnInternetRestore: v })) },
  { id: 'git-mode', label: 'New chat checkout', group: 'git', keywords: 'git worktree branch', control: { kind: 'select', options: [{ value: 'worktree', label: 'Isolated worktree' }, { value: 'shared', label: 'Shared project checkout' }], get: (s) => s.gitManagement?.mode ?? 'worktree', set: (v, s) => ({ gitManagement: { ...s.gitManagement, mode: v === 'shared' ? 'shared' : 'worktree' } }) } },
  { id: 'git-baseline', label: 'Worktree baseline', group: 'git', keywords: 'git head local changes', control: { kind: 'select', options: [{ value: 'head', label: 'Committed HEAD' }, { value: 'local-changes', label: 'HEAD plus local edits' }], get: (s) => s.gitManagement?.baseline ?? 'head', set: (v, s) => ({ gitManagement: { ...s.gitManagement, baseline: v === 'local-changes' ? 'local-changes' : 'head' } }) } },
  { id: 'server-controls', label: 'Show server controls', group: 'developer', keywords: 'developer restart', control: toggle((s) => s.developer?.serverControls === true, (v, s) => ({ developer: { ...s.developer, serverControls: v } })) },
  { id: 'model-switch-notice', label: 'Show model-switch token notice', group: 'developer', keywords: 'developer context tokens effort warning dont show again', control: toggle((s) => s.developer?.showContextChangeNotice !== false, (v, s) => ({ developer: { ...s.developer, showContextChangeNotice: v } })) },
  ...EXPERIMENTAL_FLAGS.map((f): SettingEntry => ({
    id: `experimental-${f.key}`, label: f.label, group: 'developer', keywords: 'experimental',
    control: toggle((s) => s.experimental?.[f.key] === true, (v, s) => ({ experimental: { ...s.experimental, [f.key]: v } })),
  })),
];

/** Each Settings group with the sections it holds, so searching "hooks" or "guardrails" can jump there. */
export const SETTINGS_PAGES: Array<{ group: string; label: string; keywords: string }> = [
  { group: 'usage', label: msg('Usage and limits'), keywords: 'spending budget electricity savings admin billing' },
  { group: 'account', label: 'Account', keywords: 'membership plan sign in milestones achievements member since' },
  { group: 'plan', label: 'Plan and billing', keywords: 'subscription pro enterprise trial invoices payment card upgrade cancel' },
  { group: 'profile', label: 'Your profile', keywords: 'profiles and about you display name email devices sign out what you do role work profile account me' },
  { group: 'support', label: 'Help out the Nekko team', keywords: 'support star starred github improve usage crash reports telemetry privacy' },
  { group: 'cloud', label: 'Sync', keywords: 'nekko cloud sync chats library devices recovery key approve computer' },
  { group: 'fleet', label: 'Fleet', keywords: 'fleet management organization team members invite share computers' },
  { group: 'hosting', label: 'Nekko Cloud or your own server', keywords: 'nekko cloud self host self-host own server relay switch' },
  { group: 'storage', label: 'Storage', keywords: 'disk space cleanup caches chat history size nekko cloud storage' },
  { group: 'data', label: 'Privacy and data', keywords: 'account download export email preferences signed-in devices close delete account' },
  { group: 'general', label: 'General', keywords: 'voice dictation voice downloads kokoro ffmpeg mp3 chat history chats archive complete idle delete confirm desktop behavior close window tray low memory language tips setup wizard' },
  { group: 'notifications', label: 'Notifications', keywords: 'alerts desktop toast billing notify finished needed approval question' },
  { group: 'customize', label: 'Look and layout', keywords: 'appearance density compact comfortable tone cat look layout message box composer panel card terminal dock bottom ide your look export style plugin sync follow other computers this computer only customize view theme agents wall fun style fonts text size accessibility bigger larger smaller sidebar motion animation animations reduce what shows show hide pieces controls simple detailed working steps smart tool calls fold reasoning hide show developer screens desktops monitors new agents placement balanced main screen' },
  { group: 'agents', label: 'Agents', keywords: 'system prompt wrapper customization prompt size profiles hooks spec-driven development orchestration delegation routes automations' },
  { group: 'safety', label: 'Safety', keywords: 'chat modes default mode no restrictions yolo ask security step-up sandbox guardrails permissions browser web tasks sign out signed in sites downloads never use' },
  { group: 'connectors', label: 'Connectors and tools', keywords: 'mcp servers terminal shell agent server cli accounts connect sign in disconnect github gitlab google gmail drive calendar microsoft outlook slack discord linear jira trello notion token key privacy' },
  { group: 'connections', label: 'Connections', keywords: 'network activity log all connections off' },
  { group: 'phone', label: 'Phone and computers', keywords: 'phone pairing qr mobile iphone remote access relay tailscale computers fleet devices' },
  { group: 'git', label: 'Git', keywords: 'git management worktrees repository projects dependency reuse separate security domain repositories checkout branch baseline remove merged project management issues pull requests' },
  { group: 'system', label: 'System', keywords: 'updates service backup import export delete reset data privacy' },
  { group: 'developer', label: 'Developer', keywords: 'developer experimental feature flags setup replay reset onboarding first visits introductions guides open a state first chat first local model simulate restore server controls token notice' },
];

/** Fired when openSettingsGroup() leaves a target for a Settings page already on screen. */
export const SETTINGS_TARGET_EVENT = 'nekko:settings-target';
let settingsTarget: string | null = null;

/** The group or section openSettingsGroup() asked for, once: Settings reads it when it mounts or hears the event. */
export function takeSettingsTarget() {
  const target = settingsTarget;
  settingsTarget = null;
  return target;
}

/**
 * Open Settings on the page holding `target`: a group id (`customize`) or any
 * `settings-<target>` anchor inside one (`computers`), or a section's
 * own id (`mcp-servers`), scrolled to it.
 */
export function openSettingsGroup(target: string) {
  settingsTarget = target;
  useStore.getState().setView('settings');
  window.dispatchEvent(new Event(SETTINGS_TARGET_EVENT));
}

const hits = (hay: string, query: string) => {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((w) => hay.toLowerCase().includes(w));
};

/** Settings groups whose name or sections contain every word of `query`. */
export const matchSettingsPages = (query: string) => SETTINGS_PAGES.filter((p) => hits(`${p.label} settings ${p.keywords}`, query));

/** Entries whose label, keywords or group contain every word of `query`. */
export const matchSettings = (query: string) => SETTINGS_INDEX.filter((e) => hits(`${e.label} ${e.keywords ?? ''} ${e.group}`, query));
