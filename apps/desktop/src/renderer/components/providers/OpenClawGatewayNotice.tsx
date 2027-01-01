import type { AppConfigStatus } from '@nekko-agent/shared';
import { tx, useTexts } from '../../texts.js';

/** The gateway keeps `/v1/chat/completions` off until its config turns it on. */
export const CHAT_ENDPOINT_KEY = 'gateway.http.endpoints.chatCompletions.enabled';

/**
 * Whether OpenClaw's chat endpoint is known to be off: its config says so, or
 * the gateway answered 404. A missing config proves nothing (OpenClaw may run
 * elsewhere), so only a config Nekko could read counts.
 */
export function chatEndpointOff(status: AppConfigStatus | null, answered404: boolean): boolean {
  if (answered404) return true;
  return !!status && status.exists && !status.error && status.facts?.chatCompletionsEnabled === false;
}

/**
 * What the OpenClaw gateway preset says when its endpoint is off: why Nekko
 * cannot chat yet, and the one action that fixes it through the config writer
 * (diff, backup, undo). Says nothing while all is well.
 */
export function OpenClawGatewayNotice({
  status,
  off,
  onEnable,
  onUndo,
}: {
  status: AppConfigStatus | null;
  off: boolean;
  onEnable: () => void;
  onUndo: () => void;
}) {
  useTexts();
  const turnedOn = !!status?.applied['enable-gateway'] && status.facts?.chatCompletionsEnabled === true;
  const readable = !!status && status.exists && !status.error;
  if (turnedOn) {
    return (
      <div className="min-w-0 text-xs text-ink-soft" role="status" data-openclaw-notice="on">
        <p>{tx("The chat endpoint is on in OpenClaw's config. Restart the gateway for it to take effect.")}</p>
        <button type="button" className="mt-1 text-ink-soft underline-offset-2 hover:text-ink hover:underline" onClick={onUndo}>{tx('Undo')}</button>
      </div>
    );
  }
  if (status?.error) {
    return <p className="min-w-0 text-xs text-warning-text" role="status" data-openclaw-notice="unreadable">{status.error}</p>;
  }
  if (!off) return null;
  return (
    <div className="min-w-0 space-y-2 text-xs" role="status" data-openclaw-notice="off">
      <p className="text-warning-text">
        {tx("OpenClaw's chat endpoint is off, so Nekko cannot talk to the gateway yet.")}
        {!readable && <> Set <code className="font-mono">{CHAT_ENDPOINT_KEY}</code> to <code className="font-mono">true</code> in its config, then restart the gateway.</>}
      </p>
      {readable && <button type="button" className="btn" onClick={onEnable} data-openclaw-enable>{tx("Turn it on in OpenClaw's config")}</button>}
    </div>
  );
}
