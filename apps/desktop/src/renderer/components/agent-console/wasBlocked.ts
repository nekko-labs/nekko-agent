import type { ToolResult } from '@nekko-agent/shared';

// Claude Code reports a permission refusal as an error with no deniedReason.
export function wasBlocked(result?: ToolResult): boolean {
  return !!result?.isError && (!!result.deniedReason || /^Blocked by a guardrail rule \(.+\)\.$/.test(result.output.trim()));
}
