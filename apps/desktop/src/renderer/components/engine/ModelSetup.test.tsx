import { describe, expect, it, vi } from 'vitest';
import type { EngineOption } from '@nekko-agent/shared';

vi.mock('../../store.js', () => ({ useStore: (select: (s: { pushToast: () => void }) => unknown) => select({ pushToast: () => undefined }) }));
import { engineOf, enginesFor } from './ModelSetup.js';

const engine = (id: EngineOption['id'], more: Partial<EngineOption> = {}): EngineOption => ({ id, name: id, detail: '', state: 'usable', installed: true, ...more });

describe("a model's engine", () => {
  it('offers every installed engine that reads a GGUF, Bloomery among them', () => {
    const engines = [engine('flyx', { installed: false }), engine('bloomery', { inUse: true }), engine('llama'), engine('mlx'), engine('airllm')];
    expect(enginesFor({ format: 'gguf' }, engines).map((e) => e.id)).toEqual(['bloomery', 'llama']);
    // Unset, the engine in use decides; the model's own choice wins while it is installed.
    expect(engineOf({ format: 'gguf' }, engines)?.id).toBe('bloomery');
    expect(engineOf({ format: 'gguf', preset: { engine: 'llama' } }, engines)?.id).toBe('llama');
    // Bloomery reads no MLX folder.
    expect(enginesFor({ format: 'mlx' }, engines).map((e) => e.id)).toEqual(['mlx']);
  });

  it('only selects installed, usable engines even on single-engine formats', () => {
    const options = [engine('mlx', { installed: false }), engine('airllm', { state: 'unsupported' }), engine('basalt')];
    expect(engineOf({ format: 'mlx' }, options)).toBeUndefined();
    expect(engineOf({ format: 'safetensors' }, options)).toBeUndefined();
    expect(engineOf({ format: 'basalt' }, options)?.id).toBe('basalt');
  });

  it('never offers Bloomery where this machine cannot start it', () => {
    const mac = [engine('llama', { inUse: true }), engine('bloomery', { state: 'planned', installed: false })];
    expect(enginesFor({ format: 'gguf' }, mac).map((e) => e.id)).toEqual(['llama']);
  });
});
