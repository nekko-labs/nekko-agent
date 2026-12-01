import type { AgentAppDef } from '@nekko-agent/shared';
import { GfBotsIcon, GfTerminalIcon } from '../../gentleface-icons.js';

/**
 * An agent app's mark: its logo (Lobe Icons, MIT, bundled in
 * `public/providers`) in the text colour, or our generic agent glyph for an app
 * with no logo we may bundle (Droid, Oh My Pi, DeepSeek Harness). The plain
 * terminal shows the terminal glyph.
 */
export function AgentAppMark({ app }: { app: AgentAppDef }) {
  if (!app.bin) return <span className="agent-app-mark"><GfTerminalIcon className="h-4 w-4" /></span>;
  if (!app.mark) return <span className="agent-app-mark" data-agent-mark="generic"><GfBotsIcon className="h-4 w-4" /></span>;
  return (
    <span className="agent-app-mark" data-agent-mark={app.mark} aria-hidden="true">
      <span className="provider-mark-inline" style={{ ['--mark' as string]: `url(./providers/${app.mark}.svg)` }} />
    </span>
  );
}
