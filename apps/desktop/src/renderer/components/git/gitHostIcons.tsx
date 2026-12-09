import React from 'react';
import { ConnectorIcon } from '../../connectorIcons.js';

export type HostKind = 'github' | 'gitlab' | 'ghe' | 'bitbucket' | 'gitea' | 'forgejo' | 'azure';

/** Marks for the Git page's hosts: Simple Icons (CC0, credited in ASSETS.md), GitHub's own for GHE, a neutral generic one for Azure DevOps. */
export function HostMark({ kind, size = 16 }: { kind: HostKind; size?: number }) {
  return <ConnectorIcon kind={kind} size={size} />;
}
