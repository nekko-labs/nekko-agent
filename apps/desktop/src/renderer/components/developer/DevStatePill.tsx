import { useStore } from '../../store.js';
import { devStateLabel } from './developerPage.js';

/**
 * While Settings > Developer shows a state, the title bar says so and ends it
 * in one click: Open a state takes you off the Settings page.
 */
export function DevStatePill() {
  const devState = useStore((s) => s.devState);
  if (!devState) return null;
  return (
    <button
      type="button"
      className="btn btn-outline dev-state-pill px-2! py-1! text-2xs"
      title="End the simulated state"
      onClick={() => useStore.getState().setDevState(null)}
    >
      Simulating {devStateLabel(devState)} · Restore
    </button>
  );
}
