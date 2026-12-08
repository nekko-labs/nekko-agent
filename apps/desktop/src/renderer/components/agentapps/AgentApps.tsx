import { useCallback, useEffect, useState } from 'react';
import { AGENT_APPS, acpAgentProvider, acpProviderId, type AgentAppDef, type AppConfigAction, type AppConfigStatus } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { Group, Row, Toggle } from '../primitives/index.js';
import { AppConfigDialog, fileName } from '../appconfig/AppConfigDialog.js';
import { AgentAppMark } from './AgentAppMark.js';
import { agentAppRowPlan, type AgentAppRowPlan } from './agentAppRows.js';
import { forgetAgentAppDetection, useAgentAppDetection } from './useAgentAppDetection.js';

// `navigator.platform` reads Win32, MacIntel or Linux on the desktop shell and in a browser alike.
const hostPlatform = () => (typeof navigator === 'undefined' ? '' : navigator.platform);

/** What each config-file app's dialog offers beyond the models: making Nekko's model its default. */
const DEFAULT_TOGGLE: Record<string, string> = {
  openclaw: "Make Nekko's model OpenClaw's default",
  codex: "Make Nekko's model Codex's default",
  opencode: "Make Nekko's model OpenCode's default",
  'qwen-code': "Make Nekko's model Qwen Code's model",
};

/** Where an app opens: a project Nekko already knows, or a folder picked here. */
type OpenIn = { kind: 'path'; path: string } | null;

/**
 * The Agent apps page (#3775): every coding agent in the catalog with its mark,
 * whether it is installed, and what Nekko can do with it now. Nekko never
 * installs or signs in on its own: an install command is shown in full and
 * runs in a visible terminal, on a click.
 */
export function AgentApps() {
  const { found, failed, refresh } = useAgentAppDetection();
  const settings = useStore((s) => s.settings);
  const activeProjectId = useStore((s) => s.activeProjectId);
  const runInNekkoTerminal = useStore((s) => s.runInNekkoTerminal);
  const openAddProvider = useStore((s) => s.openAddProvider);
  const pushToast = useStore((s) => s.pushToast);
  const providers = useStore((s) => s.providers);
  const refreshProviders = useStore((s) => s.refreshProviders);
  // The apps that can run a chat here (over ACP), installed: only they get the Local model switch.
  const [chatApps, setChatApps] = useState<Set<string>>(new Set());
  useEffect(() => {
    // A host without it (an older daemon) only loses the switch.
    Promise.resolve().then(() => window.nekko.acpApps()).then(
      (apps) => setChatApps(new Set(apps.filter((a) => a.installed).map((a) => a.id))),
      () => setChatApps(new Set()),
    );
  }, [found]);
  const [installing, setInstalling] = useState<string | null>(null);
  const [openIn, setOpenIn] = useState<OpenIn>(null);
  const [writers, setWriters] = useState<Record<string, AppConfigStatus | false>>({});
  const [dialog, setDialog] = useState<{ app: AgentAppDef; action: AppConfigAction } | null>(null);
  const platform = hostPlatform();

  // Which installed config-file apps Nekko can write to, and what it already changed there.
  const loadWriters = useCallback(() => {
    if (!found) return;
    for (const app of AGENT_APPS) {
      if (app.models.kind !== 'config-file' || !found[app.id]?.installed) continue;
      window.nekko.appConfigStatus(app.id).then(
        (status) => setWriters((w) => ({ ...w, [app.id]: status })),
        () => setWriters((w) => ({ ...w, [app.id]: false })),
      );
    }
  }, [found]);
  useEffect(loadWriters, [loadWriters]);

  const folders = settings?.workspaces ?? [];
  const project = openIn ? undefined : folders.find((f) => f.id === activeProjectId);
  const folderLabel = openIn ? fileName(openIn.path) : project?.name ?? null;
  const placement = openIn ? { cwd: openIn.path } : project ? { workspaceId: project.id } : {};

  const chooseFolder = async () => {
    const path = await window.nekko.pickFolder().catch(() => null);
    if (path) setOpenIn({ kind: 'path', path });
  };

  const copy = (command: string) => {
    void navigator.clipboard?.writeText(command).then(() => pushToast('success', 'Copied the install command.'), () => pushToast('error', 'Could not copy.'));
  };

  const runInstall = async (app: AgentAppDef, command: string) => {
    const ok = await runInNekkoTerminal({ title: `Install ${app.name}`, command });
    // The install happens in the terminal; look again when the person comes back here.
    if (ok) forgetAgentAppDetection();
  };

  const open = (app: AgentAppDef, withModels = false) => {
    void runInNekkoTerminal({
      title: withModels ? `${app.name} on Nekko's models` : app.name,
      command: app.bin,
      ...placement,
      ...(withModels && app.models.kind === 'env' ? { agentEnv: { vars: { ...app.models.vars } } } : {}),
    });
  };

  const localModelOf = (app: AgentAppDef) => providers.find((p) => p.id === acpProviderId(app.id))?.acpAgent?.localModel === true;
  // Saved on the app's chat provider (made here if the app has none yet), so nekkod leaves its chats out of the internet checks.
  const setLocalModel = async (app: AgentAppDef, on: boolean) => {
    const base = providers.find((p) => p.id === acpProviderId(app.id)) ?? acpAgentProvider(app);
    const { localModel: _old, ...acp } = base.acpAgent ?? { appId: app.id };
    try {
      await window.nekko.saveProvider({ ...base, acpAgent: { ...acp, appId: app.id, ...(on ? { localModel: true } : {}) } });
      await refreshProviders();
    } catch (e) {
      pushToast('error', `Could not save: ${String(e)}`);
    }
  };

  // A subscription app (Antigravity CLI) joins the model picker once its chat provider exists.
  const inPicker = (app: AgentAppDef) => providers.some((p) => p.id === acpProviderId(app.id));
  const addToPicker = async (app: AgentAppDef) => {
    try {
      await window.nekko.saveProvider(acpAgentProvider(app));
      await refreshProviders();
      pushToast('success', `${app.plan ?? app.name} is in the model picker.`);
    } catch (e) {
      pushToast('error', `Could not save: ${String(e)}`);
    }
  };

  const rows = AGENT_APPS.map((app) => ({
    app,
    plan: agentAppRowPlan(app, found?.[app.id], {
      platform,
      hasWriter: app.models.kind === 'config-file' ? (writers[app.id] === undefined ? undefined : writers[app.id] !== false) : undefined,
    }),
  }));

  return (
    <div data-agent-apps>
      <p className="mb-5 flex flex-wrap items-baseline gap-x-2 text-xs text-ink-faint" data-agent-apps-folder>
        {folderLabel ? <>Opens in <span className="text-ink-soft">{folderLabel}</span></> : 'Opens in your home folder'}
        <button type="button" className="text-xs text-ink-soft underline-offset-2 hover:text-ink hover:underline" onClick={() => void chooseFolder()}>Choose a folder</button>
        {failed && <span className="text-warning-text" role="status">Could not check which apps are installed. <button type="button" className="underline" onClick={refresh}>Try again</button></span>}
      </p>
      <Group>
        {rows.map(({ app, plan }) => (
          <AgentAppRow
            key={app.id}
            app={app}
            plan={plan}
            status={writers[app.id] || null}
            installOpen={installing === app.id}
            onToggleInstall={() => setInstalling((id) => (id === app.id ? null : app.id))}
            onCopy={copy}
            onInstall={(command) => void runInstall(app, command)}
            onOpen={(withModels) => open(app, withModels)}
            onClaudeSetup={() => openAddProvider('claude-code')}
            onUseModels={(action) => setDialog({ app, action })}
            localModel={chatApps.has(app.id) && !app.plan ? localModelOf(app) : null}
            inPicker={chatApps.has(app.id) && app.plan ? inPicker(app) : null}
            onAddToPicker={() => void addToPicker(app)}
            onLocalModel={(on) => void setLocalModel(app, on)}
          />
        ))}
      </Group>
      {dialog && (
        <AppConfigDialog
          app={dialog.app.id}
          action={dialog.action}
          title={dialog.action.startsWith('undo:') ? `Undo Nekko in ${dialog.app.name}` : `Use Nekko in ${dialog.app.name}`}
          confirm={dialog.action.startsWith('undo:') ? 'Undo' : `Write to ${dialog.app.name}`}
          toggle={!dialog.action.startsWith('undo:') && DEFAULT_TOGGLE[dialog.app.id] ? { key: 'makeDefault', label: DEFAULT_TOGGLE[dialog.app.id]! } : undefined}
          onClose={() => setDialog(null)}
          onDone={loadWriters}
        />
      )}
    </div>
  );
}

/** One app: what is true of it now on the row, what can be done on its trailing actions. */
export function AgentAppRow({
  app, plan, status = null, installOpen = false, localModel = null, inPicker = null,
  onToggleInstall = () => {}, onCopy = () => {}, onInstall = () => {}, onOpen = () => {}, onClaudeSetup = () => {}, onUseModels = () => {}, onLocalModel = () => {}, onAddToPicker = () => {},
}: {
  app: AgentAppDef;
  plan: AgentAppRowPlan;
  status?: AppConfigStatus | null;
  installOpen?: boolean;
  onToggleInstall?: () => void;
  onCopy?: (command: string) => void;
  onInstall?: (command: string) => void;
  onOpen?: (withModels: boolean) => void;
  onClaudeSetup?: () => void;
  onUseModels?: (action: AppConfigAction) => void;
  /** Whether its chats run on a local model; null where the app can't run a chat here. */
  localModel?: boolean | null;
  onLocalModel?: (on: boolean) => void;
  /** A subscription app: whether it is in the model picker yet; null for every other app. */
  inPicker?: boolean | null;
  onAddToPicker?: () => void;
}) {
  const applied = !!status?.applied['use-nekko'];
  const detail = plan.state === 'checking' ? 'Checking…'
    : plan.state === 'missing' ? 'Not installed'
    : !app.bin ? 'A plain shell'
    : [plan.version, applied ? "On Nekko's models" : plan.models === 'not-yet' ? "Nekko's models: not available yet" : null, inPicker ? `${app.plan} in the model picker` : null].filter(Boolean).join(' · ') || 'Installed';
  const action = 'btn btn-ghost gap-2 text-xs';
  return (
    <div data-agent-app={app.id} data-state={plan.state}>
      {/* The actions wrap under the name on a narrow window instead of squeezing it. */}
      <div className="group/row flex min-w-0 flex-wrap items-center rounded-lg" data-quiet-row>
        <div className="min-w-[14rem] flex-1">
          <Row
            leading={<AgentAppMark app={app} />}
            title={<>{app.name}{app.preview && <span className="ml-2 text-2xs font-normal text-ink-faint" data-agent-preview>Preview</span>}</>}
            detail={detail}
          />
        </div>
        <span className="flex flex-wrap items-center gap-1 pb-2 pl-9 sm:pb-0 sm:pl-0">
          {plan.state === 'missing' && plan.installCommand && (
            <button type="button" className={action} aria-expanded={installOpen} onClick={onToggleInstall}>Install</button>
          )}
          {plan.state === 'missing' && plan.homepage && (
            <a className={action} href={plan.homepage} target="_blank" rel="noreferrer">Get {app.name}</a>
          )}
          {plan.claudeSetup && <button type="button" className={action} onClick={onClaudeSetup}>Claude setup</button>}
          {inPicker === false && plan.state === 'installed' && (
            <button type="button" className={action} onClick={onAddToPicker}
              title={`Sign in once with Open in terminal, then chats can run on your ${app.plan} from the model picker.`}>Add to model picker</button>
          )}
          {plan.open && <button type="button" className={action} onClick={() => onOpen(false)}>{app.bin ? 'Open in terminal' : 'Open terminal'}</button>}
          {plan.models === 'env' && <button type="button" className={action} onClick={() => onOpen(true)} title="Starts it in a terminal that points at the Model Server">Open on Nekko's models</button>}
          {plan.models === 'writer' && (
            <button type="button" className={action} onClick={() => onUseModels('use-nekko')}>{applied ? 'Update Nekko in config' : "Use Nekko's models"}</button>
          )}
          {plan.models === 'writer' && applied && (
            <button type="button" className={action} onClick={() => onUseModels('undo:use-nekko')}>Undo</button>
          )}
          {localModel !== null && plan.state === 'installed' && (
            <span className="flex items-center gap-2 px-2 text-xs text-ink-soft" data-agent-local-model
              title={`On: ${app.name} runs on a model on this computer or network, so its chats skip Nekko's internet checks and connection notices.`}>
              Local model
              <Toggle value={localModel} onChange={onLocalModel} label={`${app.name} runs on a local model`} />
            </span>
          )}
        </span>
      </div>
      {installOpen && plan.installCommand && (
        <div className="agent-app-install mb-2 ml-8 flex flex-col gap-2" data-agent-install>
          <pre className="provider-setup-code m-0 whitespace-pre-wrap break-all" data-install-command>{plan.installCommand}</pre>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-ghost text-xs" onClick={() => onCopy(plan.installCommand!)}>Copy</button>
            <button type="button" className="btn btn-primary text-xs" onClick={() => onInstall(plan.installCommand!)}>Install in terminal</button>
            <span className="text-2xs text-ink-faint">Runs in a Nekko terminal you can see. Nothing starts until you click.</span>
          </div>
        </div>
      )}
    </div>
  );
}
