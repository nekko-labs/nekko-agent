import { WORKING_STEPS } from '@nekko-agent/shared';
import { useWorkingSteps } from '../simpleMode.js';
import { ChoiceList } from './SettingsSection.js';

/** Settings > Working steps: Smart (the default), Always show or Always fold. */
export function WorkingStepsChoice() {
  const [steps, setSteps] = useWorkingSteps();
  return <ChoiceList
    label="Working steps"
    value={steps}
    onChange={setSteps}
    items={WORKING_STEPS.map((s) => ({ value: s.id, label: s.label, detail: s.detail }))}
  />;
}
