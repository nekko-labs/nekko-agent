/**
 * Web tasks (spec/agents/web-tasks.md): what a web task's prompt is about, as
 * data. The engine sends it beside the prompt's sentence so the app can draw
 * a card. Older engines send none and the plain prompt is shown.
 */
export type WebTaskStop = 'pay' | 'password' | 'send' | 'delete' | 'script' | 'site';

export type WebTaskAsk =
  /** The one approval for a task: its goal and the sites it may use. */
  | { kind: 'task'; goal: string; sites: string[] }
  /** A step the app stopped before taking. */
  | { kind: 'stop'; stop: WebTaskStop; host: string; step: string; signedIn?: boolean }
  /** A file a page downloaded, held until the person answers. `rule`: a standing choice may cover files like it. */
  | { kind: 'download'; name: string; host: string; bytes: number; safe: boolean; folder: string; rule: boolean }
  /** Handing the browser window to the person to sign in. */
  | { kind: 'sign_in'; host: string };

/** The reasons a person can give for saying no, in the order shown. The keys are what is recorded. */
export const DECLINE_REASONS = [
  { key: 'not_asked', label: 'I didn’t ask for this' },
  { key: 'wrong_item', label: 'Wrong amount or item' },
  { key: 'do_it_myself', label: 'I’ll do it myself' },
  { key: 'not_now', label: 'Not now' },
  { key: 'no_trust', label: 'I don’t trust it with this' },
] as const;
export type DeclineReason = typeof DECLINE_REASONS[number]['key'];

const STOPS: ReadonlySet<string> = new Set(['pay', 'password', 'send', 'delete', 'script', 'site']);
const text = (v: unknown, max: number): string | null => typeof v === 'string' && v.length <= max ? v : null;

/** What arrived with a prompt, checked: a shape this build does not know is ignored and the plain prompt shows. */
export function parseWebTaskAsk(raw: unknown): WebTaskAsk | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const host = text(r.host, 253);
  if (r.kind === 'task') {
    const goal = text(r.goal, 400);
    const sites = Array.isArray(r.sites) && r.sites.length > 0 && r.sites.length <= 10 && r.sites.every((s) => text(s, 253)) ? r.sites as string[] : null;
    return goal && sites ? { kind: 'task', goal, sites } : undefined;
  }
  if (r.kind === 'stop') {
    const step = text(r.step, 400);
    return typeof r.stop === 'string' && STOPS.has(r.stop) && host !== null && step !== null
      ? { kind: 'stop', stop: r.stop as WebTaskStop, host, step, signedIn: r.signedIn === true }
      : undefined;
  }
  if (r.kind === 'download') {
    const name = text(r.name, 200), folder = text(r.folder, 4096);
    return name && folder && host !== null && typeof r.bytes === 'number' && Number.isFinite(r.bytes) && r.bytes >= 0
      ? { kind: 'download', name, host, bytes: r.bytes, safe: r.safe === true, folder, rule: r.rule === true && r.safe === true }
      : undefined;
  }
  if (r.kind === 'sign_in') return host ? { kind: 'sign_in', host } : undefined;
  return undefined;
}

/** `118 KB`, `2.4 MB`; empty when the size is not known. */
export function downloadSize(bytes: number): string {
  if (!(bytes > 0)) return '';
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The standing download choices after "always from this site" or "always save safe files". */
export function withDownloadRule(current: { safeFiles?: boolean; sites?: string[] } | undefined, always: 'site' | 'safe', host: string): { safeFiles?: boolean; sites?: string[] } {
  if (always === 'safe') return { ...current, safeFiles: true };
  const site = host.toLowerCase().replace(/^www\./, '');
  return { ...current, sites: [...new Set([...(current?.sites ?? []), site])].slice(0, 200) };
}

/** What a chat's web task is doing, as the desktop window shell reports it. */
export interface WebTaskState { active: boolean; host: string; paused: boolean; takenOver: boolean; signingIn: boolean }
export type WebTaskControl = 'pause' | 'resume' | 'takeOver' | 'handBack';
