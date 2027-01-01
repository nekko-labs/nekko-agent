import { useEffect } from 'react';
import { useStore } from '../../store.js';
import { chosen, useModelsSetup, type Chosen } from './modelsSetup.js';
import { useModelsData } from './useModelsData.js';

/**
 * What the person has ticked, against what exists: the found models and
 * servers the first step read (read again here when that step never ran, as
 * when the flow opens straight on the cloud step), and the providers already
 * connected. `null` until the engine has answered.
 */
export function useChosen(): Chosen | null {
  const s = useModelsSetup();
  const providers = useStore((st) => st.providers);
  const data = useModelsData();
  useEffect(() => {
    if (!s.known && data.found && data.servers) s.setKnown(data.found, data.servers);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.known, data.found, data.servers]);
  if (!s.known) return null;
  return chosen(s, s.known.found, s.known.servers, providers);
}
