import {
  agentAppInstallCommand,
  modelServerCanBack,
  type AgentAppDef,
  type AgentAppDetection,
  type ModelApi,
} from '@nekko-agent/shared';

/**
 * What one row of the Agent apps page shows and offers, from the catalog and
 * what the daemon found. Only what applies now is offered (design system:
 * "only what matters now"): an app that is not installed gets its install
 * command and nothing else, an installed one gets Open in terminal and, when
 * the Model Server can back it, a way to point it at Nekko's models.
 */
export type AgentAppModelsAction =
  /** Write the app's own config file, after a diff (`appconfig:*`). */
  | 'writer'
  /** Open the app in a terminal whose environment points at the Model Server. */
  | 'env'
  /** The Model Server can serve this app, but Nekko has no verified writer for its config yet. */
  | 'not-yet'
  /** Nothing to offer: the app cannot take a custom endpoint, or the Model Server cannot speak its API. */
  | 'none';

export interface AgentAppRowPlan {
  state: 'checking' | 'installed' | 'missing';
  version: string | null;
  /** The vendor's install command for this platform, shown in full. Missing apps only. */
  installCommand: string | null;
  /** No command for this platform: the row links the vendor's page instead. */
  homepage: string | null;
  /** Open the app in a Nekko terminal window. */
  open: boolean;
  /** Claude Code's row links into its existing setup instead of repeating it. */
  claudeSetup: boolean;
  models: AgentAppModelsAction;
}

export function agentAppRowPlan(
  app: AgentAppDef,
  detection: AgentAppDetection | undefined,
  options: {
    platform: string;
    served?: readonly ModelApi[];
    /** Whether the daemon has a config writer for this app; `undefined` while it is not known yet. */
    hasWriter?: boolean;
  },
): AgentAppRowPlan {
  // The plain terminal needs no install and no detection.
  if (!app.bin) {
    return { state: 'installed', version: null, installCommand: null, homepage: null, open: true, claudeSetup: false, models: 'none' };
  }
  if (!detection) {
    return { state: 'checking', version: null, installCommand: null, homepage: null, open: false, claudeSetup: false, models: 'none' };
  }
  if (!detection.installed) {
    const installCommand = agentAppInstallCommand(app, options.platform) ?? null;
    return {
      state: 'missing',
      version: null,
      installCommand,
      homepage: installCommand ? null : app.homepage || null,
      open: false,
      claudeSetup: false,
      models: 'none',
    };
  }
  let models: AgentAppModelsAction = 'none';
  if (modelServerCanBack(app, options.served)) {
    if (app.models.kind === 'env') models = 'env';
    else if (app.models.kind === 'config-file') models = options.hasWriter === false ? 'not-yet' : 'writer';
  }
  return {
    state: 'installed',
    version: detection.version ?? null,
    installCommand: null,
    homepage: null,
    open: true,
    claudeSetup: app.id === 'claude-code',
    models,
  };
}
