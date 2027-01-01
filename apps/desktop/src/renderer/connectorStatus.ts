import { GATEWAY_KINDS, connectorVia, type ConnectorConfig, type ConnectorKind } from '@nekko-agent/shared';
import type { StatusTone } from './tokens.js';

export type ConnectPhase = 'looking' | 'connecting' | 'checking';
export type ConnectorHealth =
  | { state: 'checking' }
  | { state: 'ok'; at: number; count: number }
  | { state: 'problem'; at: number };

export interface StatusLine {
  tone: StatusTone;
  word: string;
  pulse?: boolean;
}

export function connectingLine(kind: ConnectorKind, phase: ConnectPhase): StatusLine {
  const looking = GATEWAY_KINDS.has(kind) ? 'Checking Hypergate…' : 'Looking for a GitHub sign-in…';
  const word = phase === 'looking' ? looking : phase === 'checking' ? 'Checking access…' : 'Connecting…';
  return { tone: 'running', word, pulse: true };
}

export function connectedLine(config: ConnectorConfig, health?: ConnectorHealth): StatusLine {
  if (health?.state === 'checking') return { tone: 'running', word: 'Checking access…', pulse: true };
  if (health?.state === 'problem') return { tone: 'danger', word: 'Check failed' };
  const via = connectorVia(config);
  const method = via?.via === 'hypergate' ? 'Through Hypergate' : 'GitHub CLI';
  const word = via ? [method, via.account].filter(Boolean).join(' · ') : 'Connected · On demand';
  return { tone: 'success', word };
}

/** Only named facts, never raw settings, server paths, errors or credentials. */
export function connectorFacts(config: ConnectorConfig, health?: ConnectorHealth) {
  const via = connectorVia(config);
  const method = via?.via === 'hypergate' ? 'Hypergate' : via?.via === 'gh' ? 'GitHub CLI'
    : config.kind === 'tasksfile' ? 'Local file' : config.kind === 'teams' ? 'Incoming webhook' : 'Saved credential';
  const facts = [{ label: 'Connection', value: method }];
  if (via?.account) facts.push({ label: 'Account', value: via.account });
  const site = config.settings?.url ?? config.settings?.site ?? config.settings?.orgUrl;
  if (typeof site === 'string') {
    try {
      const url = new URL(site);
      if (['http:', 'https:'].includes(url.protocol)) facts.push({ label: 'Server', value: url.host });
    } catch { /* Omit malformed addresses. */ }
  }
  if (config.connectedAt) facts.push({ label: 'Connected', value: new Date(config.connectedAt).toLocaleString() });
  if (health && health.state !== 'checking') {
    const result = health.state === 'ok' ? `Read ${health.count} item${health.count === 1 ? '' : 's'}` : 'Could not read. Check your sign-in or network.';
    facts.push({ label: 'Last check', value: `${result} · ${new Date(health.at).toLocaleString()}` });
  }
  return facts;
}
