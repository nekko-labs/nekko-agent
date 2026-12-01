import { memo, useContext, useEffect, useRef, useState } from 'react';
import type { AgentEvent, ToolCall, ToolResult } from '@nekko-agent/shared';
import { WatchSessionContext } from '../../agentWatches.js';
import { ChatCodeRun } from '../ChatCodeRun.js';
import { HighlightedCode } from '../HighlightedCode.js';
import { ExternalIcon } from '../../icons.js';
import { useStore } from '../../store.js';
import { terminalText, sharedOutputMessage } from '../../suggestedCommands.js';
import { LeadDots } from './ActivityGroup.js';

/** Shell tool names that get the live terminal card treatment. */
const SHELL_RE = /^(?:functions\.)?(?:bash|start_process|powershell)$/i;

export function isShellTool(name: string): boolean {
  return SHELL_RE.test(name);
}

interface Props {
  call: ToolCall;
  result?: ToolResult;
  /** True while the tool call has no result yet (the command is still running). */
  live: boolean;
  failed?: boolean;
}

/**
 * Live terminal card shown in the transcript for every shell tool call.
 *
 * While the call runs (`live=true`) the card subscribes to `tool_output_chunk`
 * agent events keyed by `call.id` and writes them into an xterm.js terminal.
 * When a `tool_task_started` event maps the call to a Claude Code task_id,
 * the Stop button sends stop_task; otherwise it aborts the whole turn.
 * A Background button appears only for Claude Code tasks.
 *
 * When the call completes (`live=false`) the xterm is disposed and the
 * accumulated output is shown in a static scrollable block.
 */
export const ToolShellCard = memo(function ToolShellCard({ call, result, live, failed }: Props) {
  const sessionId = useContext(WatchSessionContext);
  const codeRun = useContext(ChatCodeRun);
  const [chunks, setChunks] = useState<string[]>([]);
  // Set when Claude Code emits task_started for this tool call.
  const [taskId, setTaskId] = useState<string | null>(null);
  const termHostRef = useRef<HTMLDivElement>(null);
  const writtenRef = useRef(0);
  const termRef = useRef<{ write(d: string): void; dispose(): void } | null>(null);

  const command = typeof call.input.command === 'string' ? call.input.command : JSON.stringify(call.input);
  const isPS = /powershell$/i.test(call.name);

  // Subscribe to live output chunks.
  useEffect(() => {
    if (!live || !sessionId) return;
    return window.nekko.onAgentEvent((e: AgentEvent) => {
      if (e.type === 'tool_output_chunk' && e.sessionId === sessionId && e.toolCallId === call.id) {
        setChunks((prev) => [...prev, e.chunk]);
      }
      if (e.type === 'tool_task_started' && e.sessionId === sessionId && e.toolCallId === call.id) {
        setTaskId(e.taskId);
      }
    });
  }, [sessionId, call.id, live]);

  // Write newly-arrived chunks to xterm.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    while (writtenRef.current < chunks.length) {
      term.write(chunks[writtenRef.current]);
      writtenRef.current++;
    }
  }, [chunks]);

  // Mount xterm while running.
  useEffect(() => {
    if (!live) return;
    const el = termHostRef.current;
    if (!el) return;

    let disposed = false;
    void (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import('@xterm/xterm'),
        import('@xterm/addon-fit'),
      ]);
      if (disposed) return;

      const cs = getComputedStyle(document.documentElement);
      const v = (name: string, fb: string) => cs.getPropertyValue(name).trim() || fb;
      const term = new Terminal({
        fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
        fontSize: 12,
        lineHeight: 1.2,
        disableStdin: true,
        cursorBlink: false,
        scrollback: 1000,
        allowProposedApi: true,
        theme: {
          background: v('--surface-2', '#f2f2f7'),
          foreground: v('--ink', '#17171d'),
          cursor: v('--accent', '#5a2352'),
        },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(el);
      try { fit.fit(); } catch { /* not laid out yet */ }

      termRef.current = term;

      while (writtenRef.current < chunks.length) {
        term.write(chunks[writtenRef.current]);
        writtenRef.current++;
      }
    });

    return () => {
      disposed = true;
      termRef.current?.dispose();
      termRef.current = null;
      writtenRef.current = 0;
    };
  // Intentionally omit `chunks` - we drain new ones in the separate effect above.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);

  const rawOutput = chunks.length > 0 ? chunks.join('') : (result?.output ?? '');
  const staticOutput = rawOutput.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '').trim();

  const shareOutput = () => {
    if (!rawOutput) return;
    const text = terminalText(rawOutput, 80);
    if (codeRun?.share) {
      codeRun.share(sharedOutputMessage(text));
    }
  };

  const stop = () => {
    if (!sessionId) return;
    if (taskId) {
      void window.nekko.stopTask(sessionId, call.id);
    } else {
      void window.nekko.abortChat(sessionId);
    }
  };

  const background = () => {
    if (sessionId && taskId) void window.nekko.backgroundTask(sessionId, call.id);
  };

  const openTerminalPanel = () => {
    const terminals = useStore.getState().terminals;
    const agentTerm = terminals.find((t) => t.sessionId === sessionId && t.id.startsWith('agent_'));
    if (agentTerm) useStore.getState().openTerminalPane(agentTerm.id);
  };

  const isFailed = failed || result?.isError;
  const isDone = !live && result !== undefined;
  const statusGlyph = isFailed ? '✗' : isDone ? '✓' : null;
  const statusColour = isFailed ? 'text-danger' : 'text-status-ok';

  return (
    <div
      className={[
        'mt-0.5 overflow-hidden rounded border text-xs',
        'motion-safe:transition-all',
        live
          ? 'border-accent/30 bg-surface-2 shadow-md ring-1 ring-accent/15'
          : 'border-line bg-transparent',
      ].join(' ')}
      data-tool-shell-card
      data-call-id={call.id}
      data-live={live || undefined}
    >
      {/* Command header */}
      <div className="flex min-w-0 items-center gap-2 px-2 py-1">
        {live && <LeadDots />}
        {!live && statusGlyph && (
          <span className={`shrink-0 font-medium ${statusColour}`}>{statusGlyph}</span>
        )}
        <div className="min-w-0 flex-1 overflow-hidden">
          <HighlightedCode language={isPS ? 'powershell' : 'bash'} text={command} />
        </div>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {live && taskId && (
            <button
              type="button"
              className="quiet-tab code-action items-center!"
              title="Move this task to the background"
              onClick={background}
            >
              Background
            </button>
          )}
          {live && (
            <button
              type="button"
              className="quiet-tab code-action items-center! text-danger"
              title={taskId ? 'Stop this task' : 'Stop this turn'}
              onClick={stop}
            >
              {taskId ? 'Stop task' : 'Stop turn'}
            </button>
          )}
          {rawOutput && codeRun?.share && (
            <button
              type="button"
              className="quiet-tab code-action items-center!"
              title="Share output into composer"
              onClick={shareOutput}
            >
              Share
            </button>
          )}
          <button
            type="button"
            className="quiet-tab code-action items-center!"
            title="Open agent terminal in a panel"
            onClick={openTerminalPanel}
          >
            <ExternalIcon className="h-3 w-3" />
          </button>
        </span>
      </div>

      {/* Live xterm view */}
      {live && (
        <div
          ref={termHostRef}
          className="border-t border-line"
          style={{ height: 160 }}
          data-shell-xterm
        />
      )}

      {/* Static output view (after done) */}
      {!live && staticOutput && (
        <pre className="max-h-60 overflow-auto border-t border-line px-2 py-1 text-xs leading-relaxed text-ink-faint whitespace-pre-wrap [overflow-wrap:anywhere]">
          {staticOutput}
        </pre>
      )}
    </div>
  );
});
