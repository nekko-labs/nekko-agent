import { ONBOARDING_VERSION, WORK_USES, findThemePreset, isPluginThemeId, telemetryChoice, themePresetOf, workProfileForUse, type AppSettings, type ThemeMode, type WorkProfile, type WorkUse } from '@nekko-agent/shared';
import { cloudApi } from '../../cloudApiHelper.js';
import { useStore } from '../../store.js';
import { PROFILES } from './aboutYou.js';
import { OFFLINE_MODE_ID } from './MakeItYoursStep.js';
import { seedDetailFromUses } from './seedDetail.js';

/** What setup asked, as the person's Nekko account keeps it (#4621, decision 0173). Never the email, the About you note or anything about this computer. */
export interface SetupAnswers {
  name?: string;
  uses?: WorkUse[];
  workProfile?: WorkProfile;
  firstTimeAI?: boolean;
  theme?: ThemeMode;
  themePreset?: string;
  accent?: string;
  accent2?: string;
  /** Every save carries it, so its absence means setup's answers were never saved. */
  internet: boolean;
  reports?: boolean;
}

/** Setup never waits longer than this for the account's answers. */
const RESTORE_WAIT_MS = 4000;

const hex = (v: unknown) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : undefined);

/** The valid answers in `raw`, or null when there are none. Used both ways: the API refuses a bad value, and this app doesn't trust what comes back. */
export function cleanSetupAnswers(raw: unknown): SetupAnswers | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (typeof r.internet !== 'boolean') return null;
  const out: SetupAnswers = { internet: r.internet };
  const name = typeof r.name === 'string' ? r.name.trim().slice(0, 60) : '';
  if (name) out.name = name;
  const uses = Array.isArray(r.uses) ? [...new Set(r.uses)].filter((u): u is WorkUse => WORK_USES.includes(u)) : [];
  if (uses.length) out.uses = uses;
  const profile = PROFILES.find((p) => p.id === r.workProfile);
  if (profile) out.workProfile = profile.id;
  if (typeof r.firstTimeAI === 'boolean') out.firstTimeAI = r.firstTimeAI;
  if (typeof r.reports === 'boolean') out.reports = r.reports;
  // A plugin's theme needs that plugin, so it stays on the computer that has it.
  const preset = typeof r.themePreset === 'string' && !isPluginThemeId(r.themePreset) ? findThemePreset(r.themePreset) : undefined;
  if (preset && (r.theme === 'light' || r.theme === 'dark' || r.theme === 'system')) {
    Object.assign(out, { theme: r.theme, themePreset: preset.id, accent: hex(r.accent) ?? preset.accent, accent2: hex(r.accent2) ?? preset.accent2 });
  }
  return out;
}

/** This computer's answers. One left blank is left out, so it never erases what the account already has. */
export function answersOf(s: AppSettings): SetupAnswers | null {
  return cleanSetupAnswers({
    ...s,
    name: s.userName,
    themePreset: themePresetOf(s) ?? s.theme,
    internet: s.defaultSavedModeId !== OFFLINE_MODE_ID,
    reports: s.telemetry?.enabled,
  });
}

/**
 * The settings a restore writes. Reports only ever go off: turning them on takes
 * the switch on Make it yours, which a restore skips (decision 0173).
 */
export function restorePatch(s: AppSettings, a: SetupAnswers): Partial<AppSettings> {
  const { name, internet, reports, ...rest } = a;
  const patch: Partial<AppSettings> = { ...rest, onboarding: { version: ONBOARDING_VERSION, ...s.onboarding, restored: true } };
  if (name) patch.userName = name;
  if (a.uses && !a.workProfile) patch.workProfile = workProfileForUse(a.uses[0]);
  if (!internet) patch.defaultSavedModeId = OFFLINE_MODE_ID;
  if (reports === false) patch.telemetry = telemetryChoice(false);
  return patch;
}

/** Someone already answered on this computer (a replay, or Back from You): those answers stay. */
export const answeredHere = (s: AppSettings) => !!s.userName?.trim() || !!s.uses?.length || s.firstTimeAI !== undefined;

/**
 * After signing in during setup: bring the account's answers to this computer.
 * Anything else (none saved, offline, slow, an older Nekko Cloud) changes
 * nothing, and setup asks its questions.
 */
export async function restoreSetupAnswers(): Promise<void> {
  const before = useStore.getState().settings;
  if (!before || answeredHere(before)) return;
  try {
    const profile = await Promise.race([
      cloudApi<{ setup?: unknown } | null>('GET', '/v1/account/profile'),
      new Promise<null>((done) => { setTimeout(() => done(null), RESTORE_WAIT_MS); }),
    ]);
    const answers = cleanSetupAnswers(profile?.setup);
    if (!answers) return;
    const settings = await window.nekko.updateSettings(restorePatch(useStore.getState().settings ?? before, answers));
    useStore.setState({ settings });
    useStore.getState().applyTheme();
    if (answers.uses) await seedDetailFromUses(answers.uses);
  } catch {
    // Setup carries on with its questions.
  }
}

/**
 * Keep this computer's answers with the account, when signed in. Best effort:
 * a save that doesn't arrive is made up by the next one. `forget` names
 * answers the person just cleared.
 */
export async function saveSetupAnswers(settings: AppSettings | null, forget: Partial<Record<keyof SetupAnswers, null>> = {}): Promise<void> {
  const setup = settings && answersOf(settings);
  if (!setup) return;
  try {
    if (!(await window.nekko.cloudStatus())?.signedIn) return;
    await cloudApi('PUT', '/v1/account/profile', { setup: { ...setup, ...forget } });
  } catch {
    // Saved here either way.
  }
}
