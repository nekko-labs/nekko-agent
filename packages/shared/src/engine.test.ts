import { describe, expect, it } from 'vitest';
import { ENGINES, cannotLoadReason, engineForFormat, modelModality, needsNewerEngine, unsupportedLoadReason, type ModelFormat } from './engine.js';

/**
 * What a GGUF is for, before anyone tries to serve it.
 *
 * The classification is what keeps a diffusion checkpoint or a speech
 * recognizer from being offered a Load button it can only fail behind, so the
 * tests cover the architectures this machine's library actually surfaced.
 */

describe('modelModality', () => {
  it('reads diffusion architectures as image generation, not chat', () => {
    expect(modelModality({ architecture: 'sd3' })).toBe('image');
    expect(modelModality({ architecture: 'flux' })).toBe('image');
    expect(modelModality({ architecture: 'sdxl' })).toBe('image');
    // GGUF writes these with an underscore (QuantStack's Qwen Image is `qwen_image`).
    expect(modelModality({ architecture: 'qwen_image' })).toBe('image');
    expect(modelModality({ architecture: 'z_image' })).toBe('image');
  });

  it('reads speech architectures as audio', () => {
    expect(modelModality({ architecture: 'whisper' })).toBe('audio');
    expect(modelModality({ architecture: 'parakeet' })).toBe('audio');
  });

  it('reads speculative-decoding heads as drafts', () => {
    expect(modelModality({ architecture: 'dflash-draft' })).toBe('draft');
    expect(modelModality({ architecture: 'eagle' })).toBe('draft');
    expect(modelModality({ architecture: 'dflash' })).toBe('draft');
    // Google's Gemma 4 drafter, not a Gemma 4 vision model.
    expect(modelModality({ architecture: 'gemma4-assistant' })).toBe('draft');
  });

  it('reads encoders as embedding models', () => {
    expect(modelModality({ architecture: 'bert' })).toBe('embedding');
    expect(modelModality({ architecture: 'nomic-bert' })).toBe('embedding');
    expect(modelModality({ architecture: 'jina-bert-v2' })).toBe('embedding');
  });

  it('reads vision-capable architectures as vision even before a projector is found', () => {
    expect(modelModality({ architecture: 'gemma4' })).toBe('vision');
    expect(modelModality({ architecture: 'muse-glimmer' })).toBe('vision');
    expect(modelModality({ architecture: 'deepseek2-ocr' })).toBe('vision');
    expect(modelModality({ architecture: 'qwen2vl' })).toBe('vision');
    expect(modelModality({ architecture: 'nemotron_h_omni' })).toBe('vision');
    // Qwen 3.5 to 3.8, Qwen 4 and Inkling 2 see without a "vl" in their name.
    for (const architecture of ['qwen35', 'qwen35moe', 'qwen4exp', 'inkling2_loop']) {
      expect(modelModality({ architecture })).toBe('vision');
    }
  });

  it('treats a sibling projector as vision evidence whatever the architecture says', () => {
    expect(modelModality({ architecture: 'qwen35', hasProjector: true })).toBe('vision');
    expect(modelModality({ hasProjector: true })).toBe('vision');
  });

  it('leaves ordinary chat architectures alone', () => {
    expect(modelModality({ architecture: 'llama' })).toBe('chat');
    expect(modelModality({ architecture: 'qwen3' })).toBe('chat');
    expect(modelModality({ architecture: 'nemotron_h_moe' })).toBe('chat');
    expect(modelModality({})).toBe('chat');
  });

  it('calls a file whose header will not read unknown, with a name hint for whisper', () => {
    expect(modelModality({ readable: false, name: 'whisper-large-v3' })).toBe('audio');
    expect(modelModality({ readable: false, name: 'something-else' })).toBe('unknown');
  });
});

describe('unsupportedLoadReason', () => {
  it('refuses the modalities llama.cpp cannot serve, naming where they do run', () => {
    expect(unsupportedLoadReason({ modality: 'image', name: 'FLUX' })).toMatch(/image-generation.*stable-diffusion\.cpp/i);
    expect(unsupportedLoadReason({ modality: 'audio', name: 'Whisper' })).toMatch(/speech-recognition/i);
    expect(unsupportedLoadReason({ modality: 'draft', name: 'EAGLE' })).toMatch(/draft/i);
    expect(unsupportedLoadReason({ modality: 'unknown', name: 'x' })).toMatch(/not a readable GGUF/i);
  });

  it('returns nothing for the kinds the engine can serve', () => {
    expect(unsupportedLoadReason({ modality: 'chat' })).toBeUndefined();
    expect(unsupportedLoadReason({ modality: 'vision' })).toBeUndefined();
    expect(unsupportedLoadReason({ modality: 'embedding' })).toBeUndefined();
  });

  it('classifies for itself when only the architecture is given', () => {
    expect(unsupportedLoadReason({ name: 'FLUX.2', modality: modelModality({ architecture: 'flux' }) })).toMatch(
      /image-generation/,
    );
    expect(unsupportedLoadReason({ name: 'Qwen3' })).toBeUndefined();
  });

  it('sends a safetensors folder to AirLLM, with its own reason when it cannot run here', () => {
    expect(unsupportedLoadReason({ format: 'safetensors', name: 'Llama 3', airllmRunnable: true })).toBeUndefined();
    // A Basalt pack is not a readable GGUF and must not be called one; the load names the install it needs.
    expect(unsupportedLoadReason({ format: 'basalt', name: 'Qwen3.8-27B-QUASAR-NVFP4', readable: false, modality: 'chat' })).toBeUndefined();
    expect(unsupportedLoadReason({ format: 'basalt', name: 'Pack', readable: false })).toBeUndefined();
    expect(unsupportedLoadReason({ format: 'safetensors', name: 'Qwen3', airllmRunnable: false, airllmNote: 'AirLLM on a Mac runs Llama and Mistral-style models only.' }))
      .toBe('AirLLM on a Mac runs Llama and Mistral-style models only.');
    expect(unsupportedLoadReason({ format: 'safetensors', name: 'Llama 3' }))
      .toBe('Llama 3 needs AirLLM, which runs on an NVIDIA GPU (Windows or Linux) or an Apple Silicon Mac.');
  });
});

describe('engineForFormat', () => {
  it('follows the file, and every engine has its docs anchor', () => {
    expect([undefined, 'gguf', 'mlx', 'safetensors'].map((f) => engineForFormat(f as ModelFormat | undefined))).toEqual(['llamacpp', 'llamacpp', 'mlx', 'airllm']);
    expect(ENGINES.map((e) => e.docsUrl.split('#')[1])).toEqual(['llamacpp', 'mlx-lm', 'airllm']);
  });
});

describe('needsNewerEngine', () => {
  it('is true only for a block an engine update fixes', () => {
    expect(needsNewerEngine({ loadCheck: { level: 'blocked', cause: 'engineAge', reason: 'x' } })).toBe(true);
    expect(needsNewerEngine({ loadCheck: { level: 'blocked', cause: 'weightFormat', reason: 'x' } })).toBe(false);
    expect(needsNewerEngine({ loadCheck: { level: 'warning', cause: 'engineAge', reason: 'x' } })).toBe(false);
    expect(needsNewerEngine({ loadCheck: { level: 'blocked', reason: 'x' } })).toBe(false);
    expect(needsNewerEngine({})).toBe(false);
  });
});

describe('cannotLoadReason', () => {
  const blocked = { level: 'blocked', reason: 'Needs a newer engine.' } as const;
  const warning = { level: 'warning', reason: 'It may not load.' } as const;

  it('adds what the engine in use refuses to what no engine can run', () => {
    expect(cannotLoadReason({ name: 'Qwen3', loadCheck: blocked })).toBe('Needs a newer engine.');
    expect(cannotLoadReason({ modality: 'draft', name: 'EAGLE', loadCheck: blocked })).toMatch(/draft/i);
  });

  it('lets a warning through, since the engine gets to try', () => {
    expect(cannotLoadReason({ name: 'Qwen3', loadCheck: warning })).toBeUndefined();
    expect(cannotLoadReason({ name: 'Qwen3' })).toBeUndefined();
  });
});
