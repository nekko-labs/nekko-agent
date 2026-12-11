import { surfacePlugin } from '@nekko-agent/shared';
import { openSettingsGroup } from '../settingsIndex.js';

/**
 * What a slot draws for a surface id nobody registers (#4332): a plugin's
 * panel after the plugin was turned off or removed, or a page this version
 * does not have. The layout keeps the id, so the surface comes back when its
 * plugin does.
 */
export function MissingSurface({ id, compact = false }: { id: string; compact?: boolean }) {
  const plugin = surfacePlugin(id);
  return (
    <div className={`flex h-full w-full flex-col items-center justify-center gap-1.5 text-center text-sm text-ink-soft ${compact ? 'p-3' : 'p-8'}`} role="note" data-missing-surface={id}>
      <strong className="text-ink">{plugin ? 'This plugin is off or removed' : 'Not in this version'}</strong>
      <span className="max-w-md">
        {plugin
          ? <>The panel <code>{id}</code> comes back when <code>{plugin}</code> is on again.</>
          : <>Nekko has nothing called <code>{id}</code>. It may come from a newer version.</>}
      </span>
      {plugin && <button type="button" className="btn btn-ghost mt-1" onClick={() => openSettingsGroup('plugins')}>Open Plugins</button>}
    </div>
  );
}
