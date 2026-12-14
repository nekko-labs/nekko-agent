import React from 'react';
import { PLUGIN_LEVELS, type PluginConnectorSummary, type PluginGitSource, type PluginLevel } from '@nekko-agent/shared';
import { StatusDot } from './primitives/Badge.js';

/** Style neutral, Mod Petrol, Full access danger: a dot and a word. */
const LEVEL_TONE: Record<PluginLevel, 'neutral' | 'info' | 'danger'> = { style: 'neutral', mod: 'info', full: 'danger' };

export function LevelWord({ level, badge = false }: { level: PluginLevel; badge?: boolean }) {
  const l = PLUGIN_LEVELS[level];
  return (
    <span className="inline-flex items-center gap-1.5" data-level={level}>
      <StatusDot tone={LEVEL_TONE[level]} />
      <span className={level === 'full' ? 'text-danger-text' : undefined}>{l.name}</span>
      {badge && <span className="text-ink-faint">· {l.badge}</span>}
    </span>
  );
}

/**
 * The connector badges beside the level (decision 0157): connectors never raise
 * the level, so a plugin that brings one says so on its own. Local is in the
 * danger colour, like Full access; remote names the hosts it talks to.
 */
export function ConnectorWords({ connectors, badge = false }: { connectors?: PluginConnectorSummary[]; badge?: boolean }) {
  const list = connectors ?? [];
  const local = list.some((c) => c.local);
  const hosts = [...new Set(list.filter((c) => !c.local && c.host).map((c) => c.host!))];
  if (!local && !hosts.length) return null;
  return (
    <>
      {local && (
        <span className="inline-flex items-center gap-1.5" data-connector-badge="local">
          <StatusDot tone="danger" />
          <span className="text-danger-text">Local connector</span>
          {badge && <span className="text-ink-faint">· Runs a program on your computer</span>}
        </span>
      )}
      {hosts.length > 0 && (
        <span className="inline-flex items-center gap-1.5" data-connector-badge="remote">
          <StatusDot tone="info" />
          <span>Remote connector</span>
          {badge && <span className="text-ink-faint">· Talks to {hosts.join(', ')}</span>}
        </span>
      )}
    </>
  );
}

/** A Git source in words: the address (and branch or tag) and the short commit read. */
export const gitSourceWords = (s: PluginGitSource): string =>
  `${s.url.replace(/^https:\/\//, '')}${s.ref ? ` @ ${s.ref}` : ''} · ${s.commit.slice(0, 7)}`;
