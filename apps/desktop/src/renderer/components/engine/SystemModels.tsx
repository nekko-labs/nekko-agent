import { VoiceSettings } from '../VoiceSettings.js';
import { ChevronIcon } from '../../icons.js';

/** The OS or Nekko Voice runs these, independently of the local model server. Folded until asked for. */
export function SystemModels() {
  return <details data-models-section="system" className="fold-panel">
    <summary className="fold-panel-head">
      <span className="fold-panel-title">
        System models
        <ChevronIcon className="fold-panel-chevron" aria-hidden="true" />
      </span>
      <span className="ml-auto text-xs text-ink-faint" data-fold-summary>Speech and voice</span>
    </summary>
    <div className="fold-panel-body">
      <VoiceSettings compact showHeading={false} />
    </div>
  </details>;
}
