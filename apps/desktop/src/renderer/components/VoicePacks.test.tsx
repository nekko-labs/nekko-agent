import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { VoicePackStatus } from '@nekko-agent/shared';
import { FfmpegRow, FfmpegRowView, PackAction } from './VoicePacks.js';

const pack: VoicePackStatus = {
  id: 'kokoro', label: 'Kokoro voices', version: 'v', licence: 'Apache-2.0', notice: '', bytes: 165e6,
  installed: false, installing: false, progress: 0, error: null,
};

describe('voice pack actions', () => {
  const act = vi.fn(async () => {});
  it('offers the download, shows its progress with Cancel, and Remove once installed', () => {
    expect(renderToStaticMarkup(<PackAction pack={pack} act={act} compact />)).toContain('data-pack-install="kokoro"');
    const going = renderToStaticMarkup(<PackAction pack={{ ...pack, installing: true, progress: 0.42 }} act={act} />);
    expect(going).toContain('42%');
    expect(going).toContain('Cancel');
    expect(renderToStaticMarkup(<PackAction pack={{ ...pack, installed: true }} act={act} />)).toContain('Remove');
    // The setup card has nothing to say once the voices are there.
    expect(renderToStaticMarkup(<PackAction pack={{ ...pack, installed: true }} act={act} compact />)).toBe('');
  });
});

describe('the ffmpeg row', () => {
  it('says which ffmpeg Voice runs and where it came from', () => {
    const html = renderToStaticMarkup(<FfmpegRow ffmpeg={{ path: '/opt/homebrew/bin/ffmpeg', source: 'system' }} />);
    expect(html).toContain('/opt/homebrew/bin/ffmpeg');
    expect(html).toContain('found on this computer');
    expect(html).toContain('GPL ones with x264 included');
  });
  it('explains what needs it when there is none, and shows a chosen path with Clear', () => {
    expect(renderToStaticMarkup(<FfmpegRow ffmpeg={null} />)).toContain('MP3 files, edits and voice overs need it');
    const chosen = renderToStaticMarkup(<FfmpegRowView ffmpeg={{ path: '/x/ffmpeg', source: 'setting' }} chosen="/x/ffmpeg" save={async () => {}} />);
    expect(chosen).toContain('value="/x/ffmpeg"');
    expect(chosen).toContain('Clear');
  });
});
