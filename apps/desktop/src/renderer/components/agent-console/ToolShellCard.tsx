import { wasBlocked } from './wasBlocked.js';
import { memo, useContext, useEffect, useRef, useState } from 'react';
import type { AgentEvent, ToolCall, ToolResult } from '@nekko-agent/shared';
import { WatchSessionContext } from '../../agentWatches.js';
import { ChatCodeRun } from '../ChatCodeRun.js';
import { HighlightedCode } from '../HighlightedCode.js';
import { ExternalIcon } from '../../icons.js';
import { useStore } from '../../store.js';
import { readTheme } from '../TerminalPane.js';
import { StatusIcon } from '../WorkspaceCard.js';
import { terminalText, sharedOutputMessage } from '../../suggestedCommands.js';
import { RestOfOutput } from './RestOfOutput.js';
import { LeadDots } from './ActivityGroup.js';

/** Shell tool names that get the live terminal card treatment. */
const SHELL_RE = /^(?:functions\.)?(?:bash|start_process|powershell)$/i;

export function isShellTool(name: string): boolean {
  return SHELL_RE.test(name);
}

/** A terminal row before xterm has measured its own (12px type at 1.2 line height). */
const ROW_PX_GUESS = 18;
/** The live terminal grows with its output up to this many rows, then scrolls. */
const MAX_ROWS = 5;
/** Space under output that does not end in a newline (pb-2). */
export const PAD_PX = 8;

/**
 * The live terminal's rows for what has streamed so far: none before the
 * first line, then one per line up to MAX_ROWS. A command that prints nothing
 * (output piped through `tail`, say) leaves no empty box. Output that ends in
 * a newline leaves the cursor on an empty row below it: that row is counted
 * (or the first line scrolls away) and stands in for the padding.
 */
export function liveTerminalRows(streamed: string): { rows: number; padded: boolean } {
  const text = streamed.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '').replace(/\r\n/g, '\n');
  if (!text.trim()) return { rows: 0, padded: false };
  const trimmed = text.replace(/\n+$/, '');
  const cursorRow = trimmed.length < text.length;
  return { rows: Math.min(trimmed.split('\n').length + (cursorRow ? 1 : 0), MAX_ROWS), padded: !cursorRow };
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
  const fitRef = useRef<{ fit(): void } | null>(null);
  // xterm's own row height once it has measured its font.
  const [rowPx, setRowPx] = useState(ROW_PX_GUESS);
  const chunksRef = useRef(chunks);
  chunksRef.current = chunks;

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

      const term = new Terminal({
        fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
        fontSize: 12,
        lineHeight: 1.2,
        disableStdin: true,
        cursorBlink: false,
        scrollback: 1000,
        allowProposedApi: true,
        // The same theme as every other terminal, from the app's tokens.
        theme: readTheme(),
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(el);
      try { fit.fit(); } catch { /* not laid out yet */ }

      termRef.current = term;
      fitRef.current = fit;
      // The measured cell height (no public API for it); the guess stands if it moves.
      const cell = (term as unknown as { _core?: { _renderService?: { dimensions?: { css?: { cell?: { height?: number } } } } } })
        ._core?._renderService?.dimensions?.css?.cell?.height;
      if (cell && cell > 0) setRowPx(cell);

      // Whatever arrived while xterm loaded (the ref, not this effect's first render).
      const arrived = chunksRef.current;
      while (writtenRef.current < arrived.length) {
        term.write(arrived[writtenRef.current]);
        writtenRef.current++;
      }
    })();

    return () => {
      disposed = true;
      termRef.current?.dispose();
      termRef.current = null;
      fitRef.current = null;
      writtenRef.current = 0;
    };
  // Intentionally omit `chunks` - we drain new ones in the separate effect above.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);

  // While it runs, what streamed. Once it ends, the fuller of the two: a
  // foreground command's result holds all of it (the last poll can miss the
  // end), a backgrounded one's result only says it moved to the background.
  const streamed = chunks.join('');
  const { rows, padded } = liveTerminalRows(streamed);
  // Whole rows, rounded up so the fit never comes out a row short.
  const xtermHeight = Math.ceil(rows * rowPx);

  // The terminal grows with its output: refit it to the new height so the
  // rows that scrolled out of a shorter box come back into view.
  useEffect(() => {
    if (xtermHeight > 0) try { fitRef.current?.fit(); } catch { /* not laid out yet */ }
  }, [xtermHeight]);

  const finished = result?.output ?? '';
  const rawOutput = live || streamed.length > finished.length ? streamed : finished;
  const staticOutput = rawOutput.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '')
    // Blank lines around it go; the first line's indent stays, as the command printed it.
    .replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd();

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

  // The chat's agent command log, where every command it ran keeps its output.
  const openTerminalPanel = () => {
    if (sessionId) useStore.getState().openTerminalPane(`agent_${sessionId}`);
  };

  const isFailed = failed || result?.isError;
  const isDone = !live && result !== undefined;

  return (
    <div
      // The terminal's surface throughout; raised only while the command runs.
      className={[
        'mt-0.5 overflow-hidden rounded-lg bg-surface-2 text-xs',
        'motion-safe:transition-shadow motion-safe:duration-200',
        live ? 'shadow-(--shadow-md)' : '',
      ].join(' ')}
      data-tool-shell-card
      data-call-id={call.id}
      data-live={live || undefined}
    >
      {/* Command header */}
      <div className="flex min-w-0 items-center gap-2 px-2 py-1">
        {live && <LeadDots />}
        {isDone && wasBlocked(result) && <span className="text-ink-soft">Blocked</span>}
        {isDone && !wasBlocked(result) && <StatusIcon status={isFailed ? 'error' : 'done'} />}
        <div
          className="max-h-[3lh] min-w-0 flex-1 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] focus-visible:outline focus-visible:-outline-offset-1 focus-visible:outline-ring"
          tabIndex={0}
          role="region"
          aria-label="Shell command"
        >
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
          {live && sessionId && (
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
          {sessionId && <button
            type="button"
            className="quiet-tab code-action items-center!"
            title="Open the chat's command log in a panel"
            aria-label="Open in a panel"
            onClick={openTerminalPanel}
          >
            <ExternalIcon className="h-3 w-3" />
          </button>}
        </span>
      </div>

      {/* Live xterm view */}
      {live && (
        // Kept mounted at no height until the first line, so xterm is ready for it.
        // xterm fits to its own box, whole rows only; the padding sits outside it.
        <div className="overflow-hidden px-2" style={{ height: xtermHeight + (padded ? PAD_PX : 0) }} data-shell-xterm>
          <div ref={termHostRef} style={{ height: xtermHeight }} />
        </div>
      )}

      {/* Static output view (after done) */}
      {!live && staticOutput && (
        <pre className="max-h-60 overflow-auto px-2 py-1 text-xs leading-relaxed text-ink-faint whitespace-pre-wrap [overflow-wrap:anywhere]">
          {staticOutput}
        </pre>
      )}
      {!live && <RestOfOutput result={result} />}
    </div>
  );
});
