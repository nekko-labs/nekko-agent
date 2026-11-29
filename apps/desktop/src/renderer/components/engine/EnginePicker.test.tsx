// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EnginePicker, engineOptions } from './EnginePicker.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no SVG animation API; the info icon plays on hover.
for (const fn of ['pauseAnimations', 'unpauseAnimations', 'setCurrentTime']) (SVGElement.prototype as unknown as Record<string, unknown>)[fn] ??= () => {};
Object.assign(window, { nekko: { openPath: vi.fn(async () => undefined) }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });

let root: Root | undefined;
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = ''; });

function mount(format?: 'gguf' | 'mlx' | 'safetensors') {
  const el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
  act(() => root!.render(<EnginePicker format={format} />));
  return el;
}
const q = <T extends Element>(sel: string) => document.querySelector<T>(sel);
const click = (el: Element | null) => act(() => { (el as HTMLElement).click(); });

describe('engineOptions', () => {
  it('selects the engine that runs the file and lists the others disabled, with what they run', () => {
    expect(engineOptions('safetensors').map((o) => [o.engine.id, o.selected, o.disabled, o.engine.runs])).toEqual([
      ['llamacpp', false, true, 'Runs GGUF files'],
      ['mlx', false, true, 'Runs MLX folders on Apple Silicon'],
      ['airllm', true, false, 'Runs safetensors folders'],
    ]);
    expect(engineOptions(undefined).find((o) => o.selected)!.engine.id).toBe('llamacpp');
    expect(engineOptions('mlx').find((o) => o.selected)!.engine.id).toBe('mlx');
  });
});

describe('EnginePicker', () => {
  it('opens a listbox with this file’s engine selected and focused, the rest aria-disabled', () => {
    mount('safetensors');
    expect(q('[data-engine-trigger]')!.textContent).toContain('AirLLM');
    click(q('[data-engine-trigger]'));
    const options = [...document.querySelectorAll('[role="option"]')];
    expect(options.map((o) => [o.getAttribute('data-engine-option'), o.getAttribute('aria-selected'), o.getAttribute('aria-disabled')]))
      .toEqual([['llamacpp', 'false', 'true'], ['mlx', 'false', 'true'], ['airllm', 'true', null]]);
    expect(document.activeElement).toBe(q('[data-engine-option="airllm"]'));
  });

  it('pressing a disabled option changes nothing; arrows move focus; Escape closes back to the trigger', () => {
    mount('safetensors');
    click(q('[data-engine-trigger]'));
    click(q('[data-engine-option="llamacpp"]'));
    expect(q('[data-engine-picker]')).not.toBeNull();
    expect(q('[data-engine-trigger]')!.textContent).toContain('AirLLM');
    act(() => { q('[data-engine-option="airllm"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
    expect(document.activeElement).toBe(q('[data-engine-option="llamacpp"]'));
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(q('[data-engine-picker]')).toBeNull();
    expect(document.activeElement).toBe(q('[data-engine-trigger]'));
  });

  it('info on an option opens the comparison inside the open list, without selecting or closing', () => {
    mount('safetensors');
    click(q('[data-engine-trigger]'));
    click(q('[data-engine-picker] [data-engine-info="mlx"]'));
    expect(q('[data-engine-picker]')).not.toBeNull();
    expect(q('[data-engine-option="airllm"]')!.getAttribute('aria-selected')).toBe('true');
    expect(q('[data-engine-picker] [data-engine-compare]')).not.toBeNull();
    expect(q('[data-engine-column="mlx"]')!.getAttribute('aria-current')).toBe('true');
    expect(document.querySelectorAll('[data-engine-column]')).toHaveLength(3);
    expect(q<HTMLAnchorElement>('[data-engine-docs]')!.href).toBe('https://nekkoagent.com/docs/engines#mlx-lm');
  });

  it('info beside the value opens the comparison in place, on this engine, without opening the list', () => {
    mount();
    click(q('[data-engine-row] > div [data-engine-info="llamacpp"]'));
    expect(q('[data-engine-picker]')).toBeNull();
    expect(q('[data-engine-row] [data-engine-compare] [data-engine-column="llamacpp"]')!.getAttribute('aria-current')).toBe('true');
    click(q('[data-engine-docs]'));
    expect(window.nekko.openPath).toHaveBeenCalledWith('https://nekkoagent.com/docs/engines#llamacpp');
  });
});
