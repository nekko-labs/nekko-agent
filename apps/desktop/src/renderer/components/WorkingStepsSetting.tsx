import { WORKING_STEPS } from '@nekko-agent/shared';
import { useWorkingSteps } from '../simpleMode.js';
import { ChoiceList } from './SettingsSection.js';
import { tx, useTexts } from '../texts.js';

/** Settings > Working steps: Smart (the default), Always show or Always fold. */
export function WorkingStepsChoice() {
  useTexts();
  const [steps, setSteps] = useWorkingSteps();
  return <ChoiceList
    label={tx('Working steps')}
    value={steps}
    onChange={setSteps}
    items={WORKING_STEPS.map((s) => ({ value: s.id, label: tx(s.label), detail: tx(s.detail) }))}
  />;
}
