import React, { useMemo } from 'react';
import { createPortal } from 'react-dom';
import { getSessionWorkspaceIds, guessContextWindow, officialSurfaces, placeOf, reportedClaudeCodeContext, shortModelName } from '@nekko-agent/shared';
import { useCtxEstimates } from '../ctxEstimates.js';
import { useStore } from '../store.js';
import { useShown } from '../simpleMode.js';
import { usePlacements } from '../placements.js';
import { useGitStatus } from '../useGitStatus.js';
import { openFolderPicker, openModelPicker } from '../chatOpeners.js';
import { BranchIcon, FolderIcon } from '../icons.js';
import { PluginStatusItem, usePluginStatusItems } from '../mods/PluginStatusItem.js';
import { MonitorsPanel, useCpuPct } from './ResourceMonitor.js';
import { usePopover } from './ModeViews.js';
import { formatTokens } from './runtimes/verdict.js';

/*
 * The status bar along the bottom of the window (#4959, spec desktop/status-bar).
 * Off until Settings > Look and layout > What shows turns it on. It names the
 * current chat's branch, folder, model and context used, and this computer's
 * CPU; each is a button that opens what it names.
 *
 * Its two slots, `statusbar.start` and `statusbar.end`, are registry slots:
 * the official items are `statusitem.*` surfaces placed in them, and a
 * plugin's `statusItems` join them (#4976, mods/PluginStatusItem.tsx). The bar's accent fill and `--on-accent` text are
 * the pair every theme already keeps readable for the primary button.
 */

/** What the bar says about the chat on screen; absent when no chat is. */
export interface StatusFacts {
  sessionId: string;
  branch: string | null;
  folder: string | null;
  model: string;
  context: { used: number; window: number } | null;
}

/** The current chat's facts, read from the same places the chat cards and composer read them. */
export function useStatusFacts(): StatusFacts | null {
  const sessionId = useStore((s) => (s.view === 'command' ? s.activeSessionId : null));
  const session = useStore((s) => (sessionId ? s.sessions.find((c) => c.id === sessionId) ?? null : null));
  const folders = useStore((s) => s.settings?.workspaces);
  const models = useStore((s) => s.models);
  const liveCtx = useCtxEstimates((s) => (sessionId ? s[sessionId] : undefined));
  const git = useGitStatus(session ? `session:${session.id}` : undefined);
  return useMemo(() => {
    if (!session) return null;
    const info = session.modelId ? models.find((m) => m.id === session.modelId) : undefined;
    const reported = reportedClaudeCodeContext(session);
    const used = liveCtx ?? reported?.used ?? session.transcriptTokens ?? 0;
    const window = reported?.window ?? info?.contextLength ?? guessContextWindow(session.modelId);
    const resolved = session.claudeCodeContext?.model && session.claudeCodeContext.modelId === session.modelId ? session.claudeCodeContext.model : undefined;
    const primary = session.workspaceId ?? getSessionWorkspaceIds(session)[0];
    return {
      sessionId: session.id,
      branch: git?.repo ? (git.branch ?? git.head ?? null) : null,
      folder: primary ? (folders?.find((w) => w.id === primary)?.name ?? null) : null,
      model: session.autoModel ? 'Fusion' : resolved ? shortModelName(resolved) : session.modelId ? shortModelName(session.modelId, info?.name) : 'No model yet',
      context: window > 0 ? { used, window } : null,
    };
  }, [session, folders, models, liveCtx, git]);
}

const ITEM = 'statusbar-item';

/** One item of the bar: a button that says what it is and opens what it names. */
function Item({ id, label, onClick, children, ...rest }: { id: string; label: string; onClick: () => void; children: React.ReactNode } & Omit<React.ComponentProps<'button'>, 'onClick' | 'children' | 'id'>) {
  return (
    <button type="button" className={ITEM} data-statusbar-item={id} aria-label={label} title={label} onClick={onClick} {...rest}>
      {children}
    </button>
  );
}

function BranchItem({ facts }: { facts: StatusFacts | null }) {
  const setView = useStore((s) => s.setView);
  if (!facts?.branch) return null;
  return <Item id="branch" label={`Branch ${facts.branch}. Open Git`} onClick={() => setView('git')}><BranchIcon className="h-3 w-3" /><span className="truncate">{facts.branch}</span></Item>;
}

function FolderItem({ facts }: { facts: StatusFacts | null }) {
  if (!facts?.folder) return null;
  return <Item id="folder" label={`Folder ${facts.folder}. Change folder`} onClick={() => openFolderPicker(facts.sessionId)}><FolderIcon className="h-3 w-3" /><span className="truncate">{facts.folder}</span></Item>;
}

function ModelItem({ facts }: { facts: StatusFacts | null }) {
  if (!facts) return null;
  return <Item id="model" label={`Model ${facts.model}. Change model`} onClick={() => openModelPicker(facts.sessionId)}><span className="truncate">{facts.model}</span></Item>;
}

function ContextItem({ facts }: { facts: StatusFacts | null }) {
  const toggle = useStore((s) => s.toggleContextPanel);
  if (!facts?.context) return null;
  const { used, window } = facts.context;
  const text = `${formatTokens(used)} / ${formatTokens(window)}`;
  return <Item id="context" label={`Context used, ${text}. Open the context panel`} onClick={toggle}><span className="tabular-nums">{text}</span></Item>;
}

function CpuItem() {
  const cpu = useCpuPct();
  const { open, setOpen, anchor, pop, style } = usePopover(288, 4000);
  return (
    <>
      <Item
        id="cpu"
        label={`CPU ${cpu === null ? 'not read yet' : `${cpu}%`}. Open the Hardware monitor`}
        onClick={() => setOpen((o) => !o)}
        ref={anchor}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <span className="tabular-nums">cpu {cpu === null ? '—' : `${cpu}%`}</span>
      </Item>
      {open && createPortal(
        <div
          ref={pop}
          style={{ ...style, background: 'var(--surface)', boxShadow: 'var(--shadow-md)', overscrollBehavior: 'contain' }}
          className="fixed z-[100] overflow-y-auto rounded-xl border border-line p-3 text-2xs"
          role="dialog"
          aria-label="Hardware monitor"
          data-statusbar-panel
        >
          <MonitorsPanel />
        </div>,
        document.body,
      )}
    </>
  );
}

/** The official items, by surface id. A surface the registry lists that is not here draws nothing. */
const ITEMS: Record<string, (p: { facts: StatusFacts | null }) => React.ReactElement | null> = {
  'statusitem.branch': BranchItem,
  'statusitem.folder': FolderItem,
  'statusitem.model': ModelItem,
  'statusitem.context': ContextItem,
  'statusitem.cpu': CpuItem,
};

/** What sits in one slot: the official items placed there in registry order, then the plugins' (#4976). */
function Slot({ slot, facts }: { slot: 'statusbar.start' | 'statusbar.end'; facts: StatusFacts | null }) {
  const placements = usePlacements();
  const items = officialSurfaces('statusitem').filter((s) => placeOf(s, placements) === slot);
  const plugins = usePluginStatusItems(slot);
  return (
    <div className="statusbar-slot" data-statusbar-slot={slot}>
      {items.map((s) => {
        const Component = ITEMS[s.id];
        return Component ? <Component key={s.id} facts={facts} /> : null;
      })}
      {plugins.map((s) => <PluginStatusItem key={s.id} surface={s} />)}
    </div>
  );
}

function Bar() {
  const facts = useStatusFacts();
  return (
    <div className="statusbar" role="toolbar" aria-label="Status bar" data-status-bar>
      <Slot slot="statusbar.start" facts={facts} />
      <Slot slot="statusbar.end" facts={facts} />
    </div>
  );
}

/** The bar, or nothing while What shows has it off. Desktop widths only. */
export function StatusBar() {
  return useShown('statusbar') ? <Bar /> : null;
}
