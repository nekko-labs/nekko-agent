/**
 * Controlling another Mac app (spec/desktop/system-permission-card.md): what
 * the prompt is about, as data. The engine sends it beside the prompt's
 * sentence so the app can draw a card. Clients that draw none show the sentence.
 */
export interface SystemPermissionAsk {
  kind: 'control_app';
  /**
   * - `ask`: Nekko's own question, before macOS asks.
   * - `off`: refused in macOS before, so only System Settings can turn it on.
   * - `macos`: macOS's window is up.
   * - `settings`: System Settings is open.
   */
  phase: 'ask' | 'off' | 'macos' | 'settings';
  /** The app's name as macOS shows it. */
  app: string;
  /** The agent's own reason, when it asked ahead of a command. */
  reason?: string;
}

const PHASES: ReadonlySet<string> = new Set(['ask', 'off', 'macos', 'settings']);

/** What arrived with a prompt, checked: a shape this build does not know is ignored and the plain prompt shows. */
export function parseSystemPermissionAsk(raw: unknown): SystemPermissionAsk | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (r.kind !== 'control_app' || typeof r.phase !== 'string' || !PHASES.has(r.phase)) return undefined;
  if (typeof r.app !== 'string' || !r.app || r.app.length > 200) return undefined;
  const reason = typeof r.reason === 'string' && r.reason && r.reason.length <= 400 ? { reason: r.reason } : {};
  return { kind: 'control_app', phase: r.phase as SystemPermissionAsk['phase'], app: r.app, ...reason };
}
