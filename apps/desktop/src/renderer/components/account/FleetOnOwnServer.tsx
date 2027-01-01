import type { AppSettings } from '@nekko-agent/shared';
import { tx, useTexts } from '../../texts.js';
import { useStore, viewEnabled } from '../../store.js';
import { railItemVisible } from '../../nav-order.js';
import { FleetBanner } from '../cloud/FleetBanner.js';
import { ComputerArt } from '../fleet/ComputerArt.js';
import { StatusDot } from '../primitives/index.js';
import { Toggle } from '../primitives/Toggle.js';
import { SettingRow, SettingsSection } from '../SettingsSection.js';

/** Whether Fleet shows in the sidebar, and the patch that changes it. */
export function useFleetInSidebar(settings: AppSettings | null) {
  useStore((s) => s.hasFleet);
  const reachable = viewEnabled('fleet', settings);
  return {
    reachable,
    on: reachable && railItemVisible('fleet', settings?.sidebarViews),
    patch: (on: boolean): Partial<AppSettings> => ({
      sidebarViews: { ...settings?.sidebarViews, fleet: on },
      // Without a fleet on an account, the page itself waits for its switch.
      ...(on && !reachable ? { experimental: { ...settings?.experimental, fleet: true } } : {}),
    }),
  };
}

/** Fleet for someone who runs their own server and has no fleet on an account: their connected computers. */
export function FleetOnOwnServer({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => unknown }) {
  useTexts();
  const computers = useStore((s) => s.computers);
  const sidebar = useFleetInSidebar(settings);
  return (
    <SettingsSection bare id="own-fleet" title={tx('Fleet')} data-testid="own-fleet">
      <FleetBanner name={tx('Your computers, through your own server.')} computers={computers.map((c) => ({ id: c.id, kind: 'pc', online: c.state === 'online' }))} />
      <div className="mt-(--q-group)"><SettingRow title={tx('Show Fleet in the sidebar')} control={<Toggle label={tx('Show Fleet in the sidebar')} value={sidebar.on} onChange={(on) => void update(sidebar.patch(on))} />} /></div>
      <div className="mt-(--q-group) flex items-center justify-between gap-3">
        <h4 className="text-sm font-semibold">{tx('Computers')}</h4>
        {sidebar.reachable && <button type="button" className="btn" onClick={() => useStore.getState().setView('fleet')}>{tx('Open Fleet')}</button>}
      </div>
      {computers.map((c) => (
        <SettingRow key={c.id} title={<span className="flex items-center gap-4"><ComputerArt kind="pc" state={c.state === 'online' ? 'free' : 'off'} width={48} />{c.name}</span>}
          control={<span className="inline-flex items-center gap-1.5 text-xs text-ink-soft"><StatusDot tone={c.state === 'online' ? 'success' : 'neutral'} size={7} />{c.state === 'online' ? tx('Online') : tx('Offline')}</span>} />
      ))}
    </SettingsSection>
  );
}
