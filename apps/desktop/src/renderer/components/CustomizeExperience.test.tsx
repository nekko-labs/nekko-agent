import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { WorkingSteps } from '@nekko-agent/shared';
import { TONES, withTone } from '../experienceTone.js';

const page = vi.hoisted(() => ({ steps: 'smart', settings: { theme: 'dark', systemInstructions: '' } }));
vi.mock('../store.js', () => {
  const state = () => ({ settings: page.settings, pluginThemes: [], textsVersion: 0 });
  const useStore = Object.assign((pick: (s: object) => unknown) => pick(state()), { getState: state, setState: () => {} });
  return { useStore };
});
vi.mock('../simpleMode.js', async (original) => ({ ...(await original<object>()), useWorkingSteps: () => [page.steps, vi.fn()] }));
vi.mock('./WhatShowsSettings.js', () => ({ WhatShowsSettings: () => <h3>What shows</h3> }));
const { ExperienceControls } = await import('./CustomizeExperience.js');
const { TONE_SAMPLES } = await import('./ToneChoice.js');

const html = () => renderToStaticMarkup(<ExperienceControls onSettings={() => {}} />);

describe('Customize > Experience', () => {
  it('puts the theme first, then tone, and working steps last', () => {
    expect([...html().matchAll(/<h3>([^<]+)<\/h3>/g)].map((m) => m[1])).toEqual(['Theme', 'Tone', 'How agents work', 'What shows', 'Working steps']);
  });

  it('draws every tone, and shows the reply of the saved one', () => {
    page.settings.systemInstructions = withTone('Use metric units.', 'Concise');
    const markup = html();
    expect(markup.match(/class="tone-art"/g)).toHaveLength(Object.keys(TONES).length);
    expect(markup).toMatch(/aria-checked="true" tabindex="0" data-tone="Concise"/i);
    expect(markup).toContain(`<p aria-hidden="false" data-on="true">${TONE_SAMPLES.Concise}</p>`);
    expect(markup.match(/<p aria-hidden="false"/g)).toHaveLength(1);
  });

  it.each<[WorkingSteps, string[]]>([['smart', ['true', 'false']], ['show', ['true', 'true']], ['fold', ['false', 'false']]])('%s opens the sample steps as a chat would', (steps, open) => {
    page.steps = steps;
    expect([...html().matchAll(/class="steps-chat" data-open="(\w+)"/g)].map((m) => m[1])).toEqual(open);
  });
});
