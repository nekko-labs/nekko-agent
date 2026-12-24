import { OcrSettings } from '../OcrSettings.js';
import { VoiceSettings } from '../VoiceSettings.js';
import { ChevronIcon } from '../../icons.js';
import { tx, useTexts } from '../../texts.js';

/** Speech and OCR models, each run on its own and not by the local model server. Folded until asked for. */
export function SystemModels() {
  useTexts();
  return <details data-models-section="system" className="fold-panel">
    <summary className="fold-panel-head">
      <span className="fold-panel-title">
        {tx('System models')}
        <ChevronIcon className="fold-panel-chevron" aria-hidden="true" />
      </span>
      <span className="ml-auto text-xs text-ink-faint" data-fold-summary>{tx('Speech, scans and photos')}</span>
    </summary>
    <div className="fold-panel-body">
      <VoiceSettings compact showHeading={false} />
      <OcrSettings />
    </div>
  </details>;
}
