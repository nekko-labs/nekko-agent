import { create } from 'zustand';
import { useStore, viewEnabled } from '../../store.js';
import { tx } from '../../texts.js';

/** Where Fleet's guided setup is, kept outside the page so leaving it and coming back carries on (#5793). */
/** `team`, `shared` and `people` are the steps for a team or company (`TeamGuide.tsx`). */
export type GuideStep = 'open' | 'find' | 'computers' | 'parts' | 'first' | 'team' | 'shared' | 'people';
export const useFleetGuide = create<{ step: GuideStep | null; fromPhone: boolean }>(() => ({ step: null, fromPhone: false }));
export const goToGuide = (step: GuideStep | null) => useFleetGuide.setState(step ? { step } : { step, fromPhone: false });

/** Show the setup because a phone asked for it (#5794). A setup already under way stays where it is. */
export function openFleetSetup(): void {
  const { settings, setView, pushToast } = useStore.getState();
  if (!viewEnabled('fleet', settings)) { pushToast('info', tx('Turn on Fleet in Settings > Developer > Experimental first.')); return; }
  useFleetGuide.setState((g) => ({ step: g.step ?? 'open', fromPhone: true }));
  setView('fleet');
}
