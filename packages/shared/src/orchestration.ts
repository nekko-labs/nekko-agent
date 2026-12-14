/**
 * Agent orchestration, how the lead agent delegates work to sub-agents.
 *
 * A *strategy* shapes two things: whether the `spawn_agent` tool is available
 * at all, and the guidance injected into the system prompt about when to fan
 * work out. The depth/parallelism knobs bound the sub-agent tree. Everything
 * here is pure config so the host (prompt + tool gating) and the renderer
 * (settings UI) share one source of truth.
 */

export type OrchestrationStrategy = 'solo' | 'balanced' | 'swarm';

export interface OrchestrationStrategyDef {
  id: OrchestrationStrategy;
  label: string;
  /** One-line description for the settings UI. */
  description: string;
  /** Whether the `spawn_agent` tool is offered to the agent. */
  allowsSpawn: boolean;
  /** Guidance appended to the system prompt (omitted when spawning is off). */
  promptHint: string;
}

export const ORCHESTRATION_STRATEGIES: OrchestrationStrategyDef[] = [
  {
    id: 'solo',
    label: 'No subagents',
    description: 'The lead does all the work itself.',
    allowsSpawn: false,
    promptHint: '',
  },
  {
    id: 'balanced',
    label: 'Optimized (recommended)',
    description: 'The lead handles quick tasks and delegates larger pieces when useful.',
    allowsSpawn: true,
    promptHint:
      'Prefer delegating work with `spawn_agent`. For substantial requests, give workers scoped tasks early, especially independent investigations, implementation or verification. Overlap independent work where possible. Handle quick questions and tightly coupled steps directly. Review reports, integrate results and finish the task. Respect requests not to delegate.',
  },
  {
    id: 'swarm',
    label: 'Swarm only',
    description: 'The lead assigns every task to subagents and reviews their results.',
    allowsSpawn: true,
    promptHint:
      'You are the Swarm lead. Only coordinate: clarify, plan, delegate, review worker reports and summarize results. Use `spawn_agent` for every task, even a single task. Delegate research, implementation, integration and verification. Give each worker a clear deliverable and only the context it needs. Group independent assignments and sequence dependencies. Never do the work yourself, even after failure. If delegation is blocked or declined, report the blocker and stop.',
  },
];

export interface OrchestrationSettings {
  strategy: OrchestrationStrategy;
  /** Max sub-agent nesting depth (root = 0). */
  maxDepth: number;
  /** Advisory cap on how many sub-agents to run at once (surfaced in the prompt). */
  maxParallel: number;
  /** Explicit user-selected model for sub-agents. Wins over `subagentModel`; validated, never a fallback. */
  delegationRoute?: { providerId: string; modelId: string };
  /** How a sub-agent's model is chosen when no explicit route is saved and the call names none. Unset is `auto`. */
  subagentModel?: SubagentModelChoice;
  /** Target capability for automatic selection. Unset chooses smaller than the parent. */
  subagentTier?: import('./fusion.js').ModelCapability | 'smaller';
}

/**
 * The sub-agent model preference (Settings and the model selector's Subagents
 * row). The `auto` choices pick a lighter model than the chat's, so fanning
 * out does not multiply the most expensive model; `inherit` is the old
 * behaviour (the chat's own model).
 */
export type SubagentModelChoice = 'auto' | 'auto-same-provider' | 'auto-local' | 'inherit';

export const SUBAGENT_MODEL_CHOICES: { id: SubagentModelChoice; label: string; description: string }[] = [
  { id: 'auto', label: 'Lighter model', description: 'Lighter than the chat\'s model, on its provider. Only a Fusion chat may use a loaded local model.' },
  { id: 'auto-same-provider', label: 'Prefer cloud', description: 'Lighter than the chat\'s model, never leaving its provider.' },
  { id: 'auto-local', label: 'Prefer local', description: 'In Fusion, prefer a local model; otherwise stay on the chat\'s provider.' },
  // No longer offered (#4527); a setting saved before still runs subagents on the chat's own model.
  { id: 'inherit', label: 'Same model as the chat', description: 'Whatever the chat runs on.' },
];

export function subagentModelChoice(o: OrchestrationSettings | undefined): SubagentModelChoice {
  const id = o?.subagentModel;
  return SUBAGENT_MODEL_CHOICES.some((c) => c.id === id) ? id! : 'auto';
}

export const DEFAULT_ORCHESTRATION: OrchestrationSettings = {
  strategy: 'balanced',
  maxDepth: 2,
  maxParallel: 2,
};

export function getStrategy(id: OrchestrationStrategy | undefined): OrchestrationStrategyDef {
  return ORCHESTRATION_STRATEGIES.find((s) => s.id === id) ?? ORCHESTRATION_STRATEGIES[1];
}

/** Display order only. The engine catalog and its balanced fallback keep their order. */
export const ORCHESTRATION_CHOICES = (['solo', 'swarm', 'balanced'] as const).map(getStrategy);

/** The app-wide opt-out is a ceiling, not a default a preset can bypass. */
export function chatStrategy(choice?: OrchestrationStrategy, fallback?: OrchestrationStrategy): OrchestrationStrategyDef {
  return getStrategy(fallback === 'solo' ? fallback : choice ?? fallback);
}

/** A follow-up the person chose to run in a sub-agent. It is their message, shown as sent, on every engine. */
export function inSubagent(text: string): string {
  return `Do this in a subagent, then report back:\n\n${text}`;
}

/** Whether a chat can hand a follow-up to a sub-agent: its model has replied, and nothing here rules delegation out. */
export function canOfferSubagent(
  session: { orchestrationMode?: OrchestrationStrategy; messages: { role: string }[]; parentSessionId?: string; incognito?: boolean; offline?: boolean; executionMode?: string; disabledTools?: string[] },
  strategy: OrchestrationStrategy | undefined,
): boolean {
  return chatStrategy(session.orchestrationMode, strategy).allowsSpawn
    && session.messages.some((m) => m.role === 'assistant')
    && !session.parentSessionId
    && !session.incognito
    && !session.offline
    && session.executionMode !== 'sandbox'
    && !session.disabledTools?.includes('spawn_agent');
}

