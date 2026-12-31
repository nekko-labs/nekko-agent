import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import type { MediaConfiguration, Session } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { ImageModeControls } from './ImageModeControls.js';
import { ConfigurationsChip } from './ConfigurationsPanel.js';
import { SavedConfigurations } from './SavedConfigurations.js';
import { VoiceConfigurations } from './VoiceConfigurations.js';

// Server rendering reads the store's initial state, so that is what a test sets.
const set = (list?: MediaConfiguration[], defaults?: Record<string, string>) => { (useStore.getInitialState() as { settings: unknown }).settings = { mediaConfigurations: list, defaultMediaConfigurations: defaults }; };
const photo: MediaConfiguration = { id: 'sq', name: 'Square', mode: 'photo', params: { width: 1024, height: 1024, steps: 28, cfgScale: 4.5, seed: -1 } };
const clip: MediaConfiguration = { id: 'wide', name: 'Wide clip', mode: 'video', params: { width: 1024, height: 576 } };
const voice: MediaConfiguration = { id: 'slow', name: 'Slow read', mode: 'voice', params: { speed: 0.8 } as never };

describe('Save as configuration in each panel footer', () => {
  beforeEach(() => set(undefined));

  it('offers the save action in Photo, Video and Voice, and no list until something is saved', () => {
    for (const html of [
      // Photo's sits behind the stage's More.
      renderToStaticMarkup(<SavedConfigurations mode="photo" session={{ id: 's', imageParams: {} } as Session} onChange={() => {}} />),
      renderToStaticMarkup(<ImageModeControls session={{ id: 's', imageParams: {} } as Session} onChange={() => {}} busy={false} kind="video" />),
      renderToStaticMarkup(<VoiceConfigurations session={{ id: 's', chatType: 'voice' } as Session} onChange={() => {}} />),
    ]) {
      expect(html).toContain('data-save-configuration');
      expect(html).not.toContain('data-saved-configurations-trigger');
    }
  });

  it('lists only the mode\'s own configurations behind a Saved chip', () => {
    set([photo, clip, voice]);
    const inPhoto = renderToStaticMarkup(<SavedConfigurations mode="photo" session={{ id: 's', imageParams: { width: 512, height: 512 } } as Session} onChange={() => {}} busy={false} />);
    expect(inPhoto).toContain('data-saved-configurations-trigger');
    expect(inPhoto).toContain('Saved · 1');
    const inVideo = renderToStaticMarkup(<ImageModeControls session={{ id: 's', imageParams: {} } as Session} onChange={() => {}} busy={false} kind="video" />);
    expect(inVideo).toContain('Saved · 1');
  });

  it('names the saved configuration in the folded chip when the chat matches it, in the footer too', () => {
    set([voice]);
    const matching = { id: 's', chatType: 'voice', voiceParams: { speed: 0.8 } } as Session;
    expect(renderToStaticMarkup(<ConfigurationsChip session={matching} open={false} onToggle={() => {}} />)).toContain('aria-label="Configurations: Slow read"');
    expect(renderToStaticMarkup(<VoiceConfigurations session={matching} onChange={() => {}} />)).toContain('Slow read');
    const moved = { id: 's', chatType: 'voice', voiceParams: { speed: 1.25 } } as Session;
    expect(renderToStaticMarkup(<ConfigurationsChip session={moved} open={false} onToggle={() => {}} />)).not.toContain('Slow read');
  });

  it('names a Video chat\'s configuration by model and shape alone', () => {
    set([clip]);
    const chat = { id: 's', chatType: 'video', imageParams: { width: 1024, height: 576, steps: 40 } } as Session;
    expect(renderToStaticMarkup(<ConfigurationsChip session={chat} open={false} onToggle={() => {}} />)).toContain('Configurations: Wide clip');
  });
});
