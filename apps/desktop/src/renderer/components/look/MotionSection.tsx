import React from 'react';
import type { AppSettings } from '@nekko-agent/shared';
import { useT } from '../../i18n.js';
import { tx } from '../../texts.js';
import { AccessibilitySection, AnimationsSection } from '../../views/DesktopBehaviorSections.js';
import { Toggle } from '../../views/SettingsView.js';
import { GroupActivity } from '../GroupActivity.js';
import { NekkoAvatar } from '../Mascot.js';
import { PixelWaveBackground, pixelWaveFor } from '../PixelWaveBackground.js';
import { SettingRow } from '../SettingsSection.js';

/** Each effect running beside its switch: turning one off stops it where it is and dims it. */
export function MotionSection({ settings, update, wavePreset }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => unknown; wavePreset: string | undefined }) {
  const tr = useT();
  const wave = pixelWaveFor(wavePreset);
  const activity = settings.agentActivityAnimation !== false;
  const background = settings.backgroundAnimation !== false;
  return (
    <div className="motion-page">
      {/* The old subsection anchors. */}
      <div id="settings-accessibility"><AccessibilitySection settings={settings} update={update} /></div>
      <div className="motion-tiles">
        <div data-off={settings.mascotEnabled !== true || undefined}>
          <div className="motion-stage" aria-hidden="true"><span className="motion-cat"><NekkoAvatar size={72} /></span><span className="motion-box">{tx('Message Nekko Agent…')}</span></div>
          <SettingRow id="fun" title={tr('settings.mascot')} detail={tx('Sits on your message box.')} control={<Toggle aria-label={tx('Show Nekko mascot')} on={settings.mascotEnabled} onChange={(v) => update({ mascotEnabled: v })} />} />
        </div>
        <div id="settings-animations" data-off={!activity || undefined}>
          <div className="motion-stage motion-group" aria-hidden="true">
            <b><GroupActivity kind="building" animated={activity} />{tx('Working')}</b>
            <span>{tx('Fix the sign-in redirect')}</span><span>{tx('Write the release notes')}</span>
          </div>
          <AnimationsSection settings={settings} update={update} />
        </div>
        <div data-off={!background || undefined}>
          <div className="motion-stage" aria-hidden="true"><PixelWaveBackground wave={wave ?? pixelWaveFor('lilac')!} visible={background} /></div>
          <SettingRow
            title={tx('Background animation')}
            detailId="background-animation-hint"
            detail={wave
              ? tx('Moving pixel dots only in empty new-agent windows. Turn off for lower power use.')
              : tx('Pixel dots in empty new-agent windows with Lilac, Lavender and Experimental themes. This theme has none.')}
            control={<Toggle aria-label={tx('Background animation')} aria-describedby="background-animation-hint" on={background} onChange={(v) => update({ backgroundAnimation: v })} />}
          />
        </div>
      </div>
    </div>
  );
}
