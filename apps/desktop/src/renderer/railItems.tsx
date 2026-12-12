import React from 'react';
import type { MessageKey } from './i18n.js';
import type { View } from './store.js';
import type { RailGroupId } from './nav-order.js';
import { NekkoAvatar } from './components/Mascot.js';
import {
  ArtifactsColorIcon, AutomationsColorIcon, CodeColorIcon, ConnectorsColorIcon, DesignColorIcon, FleetColorIcon,
  GitColorIcon, MemoryColorIcon, ModelsColorIcon, MoreColorIcon, PluginsColorIcon, SettingsColorIcon, SkillsColorIcon, TrainingColorIcon,
} from './navIcons.js';

/** The Agent destination wears Aphelion herself, so the cat is the way in. */
// The nav rail's Agents cat is a plain silhouette: no eyes, so it reads as an icon beside the others rather than a face.
const AgentCatIcon = (_p: { className?: string }) => <NekkoAvatar size={22} stationary eyes={false} />;

export type RailKey = View | RailGroupId;
export interface RailItem { key: RailKey; labelKey: MessageKey; Icon: (p: { className?: string }) => React.JSX.Element }

/**
 * Every rail item in its default order (2026-12-11): Agents, Library, Models,
 * Code (Git, Automations), Extras (Skills, Connectors, Plugins, Fleet and the
 * experimental pages), Settings. Group membership is `RAIL_GROUPS` in nav-order.ts.
 */
export const RAIL_ITEMS: RailItem[] = [
  { key: 'command', labelKey: 'nav.command', Icon: AgentCatIcon },
  { key: 'artifacts', labelKey: 'nav.artifacts', Icon: ArtifactsColorIcon },
  { key: 'models', labelKey: 'nav.models', Icon: ModelsColorIcon },
  { key: 'code', labelKey: 'nav.code', Icon: CodeColorIcon },
  { key: 'git', labelKey: 'nav.git', Icon: GitColorIcon },
  { key: 'workflows', labelKey: 'nav.workflows', Icon: AutomationsColorIcon },
  { key: 'more', labelKey: 'nav.more', Icon: MoreColorIcon },
  { key: 'skills', labelKey: 'nav.skills', Icon: SkillsColorIcon },
  { key: 'connectors', labelKey: 'nav.connectors', Icon: ConnectorsColorIcon },
  { key: 'plugins', labelKey: 'nav.plugins', Icon: PluginsColorIcon },
  { key: 'fleet', labelKey: 'nav.fleet', Icon: FleetColorIcon },
  { key: 'training', labelKey: 'nav.training', Icon: TrainingColorIcon },
  { key: 'design', labelKey: 'nav.design', Icon: DesignColorIcon },
  { key: 'memory', labelKey: 'nav.memory', Icon: MemoryColorIcon },
  { key: 'settings', labelKey: 'nav.settings', Icon: SettingsColorIcon },
];

export const RAIL_KEYS = RAIL_ITEMS.map((i) => i.key);
export const railItem = (key: RailKey) => RAIL_ITEMS.find((i) => i.key === key)!;
