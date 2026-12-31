import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ view: 'models', computers: [] as object[], modelsComputer: null as string | null, computerChoices: {} }));
vi.mock('../store.js', () => ({ useStore: (select: (s: typeof state) => unknown) => select(state) }));
vi.mock('../chrome.js', () => ({ hasAppChrome: true }));
vi.mock('./ModelsView.js', () => ({ ModelsView: ({ localOnly }: { localOnly?: boolean }) => <div data-providers={localOnly ? 'local' : 'cloud'} /> }));
vi.mock('../components/engine/FirstLocalModel.js', () => ({ FirstLocalModel: () => <div data-first-run /> }));
vi.mock('./ModelServerView.js', () => ({ ModelServerView: ({ embedded }: { embedded?: boolean }) => <div data-server={String(embedded)} /> }));
import { activeModelsSection, guideFirstModel, MODELS_SECTIONS, ModelsWorkspace } from './ModelsWorkspace.js';

describe('Models workspace', () => {
  it('stacks Cloud above Local on one page from either destination, with a dedicated floating menu for both', () => {
    for (const view of ['models', 'modelserver']) {
      state.view = view;
      const html = renderToStaticMarkup(<ModelsWorkspace />);
      expect(html).toContain('aria-label="Models sections"');
      expect(html).toContain('class="models-layout"');
      expect(html).toContain('class="models-rail"');
      expect(html).not.toContain('class="settings-rail"');
      expect(html).toContain('id="models-local-title"');
      expect(html).toContain('id="models-cloud-title"');
      expect(html).toContain('data-providers="cloud"');
      // Cloud first, Local after, in the menu and on the page.
      expect(html.indexOf('>Cloud providers</button>')).toBeLessThan(html.indexOf('>Local model server</button>'));
      expect(html.indexOf('models-cloud-title')).toBeLessThan(html.indexOf('models-local-title'));
    }
  });
  it('waits for the engine before choosing between the guided screen and the full page', () => {
    state.view = 'modelserver';
    const html = renderToStaticMarkup(<ModelsWorkspace />);
    expect(html).not.toContain('data-server');
    expect(html).not.toContain('data-first-run');
    expect(html).toContain('data-providers="cloud"');
    // Local's own sections are not listed until the full local page is shown.
    expect(html).not.toContain('>Connected servers</button>');
    // Engines and System models are there from the start, Engines first, both folded.
    expect(html.indexOf('data-models-section="engines"')).toBeGreaterThan(-1);
    expect(html.indexOf('data-models-section="engines"')).toBeLessThan(html.indexOf('data-models-section="system"'));
    expect(html.indexOf('>Engines</button>')).toBeLessThan(html.indexOf('>System models</button>'));
    expect(html).not.toMatch(/<details[^>]* open/);
  });
  it('lists the local sections in page order under Local model server', () => {
    const ids = MODELS_SECTIONS.map((s) => s.id);
    expect(ids).toEqual(['cloud', 'local', 'engines', 'system', 'library', 'connections']);
    expect(MODELS_SECTIONS.filter((s) => 'parent' in s).every((s) => s.parent === 'local')).toBe(true);
  });
  it('spies the section at the top of the page, and the last one at the end', () => {
    const scroller = { scrollTop: 0, clientHeight: 300, scrollHeight: 2000, getBoundingClientRect: () => ({ top: 0 }), querySelectorAll: () => sections };
    const sections = ([['cloud', 0], ['local', 500], ['library', 900]] as const).map(([id, top]) => (
      { dataset: { modelsSection: id }, getBoundingClientRect: () => ({ top: top - scroller.scrollTop }) }
    ));
    const spy = () => activeModelsSection(scroller as unknown as HTMLElement);
    expect(spy()).toBe('cloud');
    scroller.scrollTop = 510;
    expect(spy()).toBe('local');
    scroller.scrollTop = 1700;
    expect(spy()).toBe('library');
  });
  it('shows a connected computer in place of the local section once it is chosen', () => {
    const studio = { id: 'c1', name: 'Mac Studio', state: 'online' };
    Object.assign(state, { computers: [studio], modelsComputer: 'c1' });
    const html = renderToStaticMarkup(<ModelsWorkspace />);
    // Not on this account: it says what to do, and manages nothing.
    expect(html).toContain('data-computer-models-denied');
    expect(html).not.toContain('data-models-section="engines"');
    Object.assign(state, { modelsComputer: null });
    expect(renderToStaticMarkup(<ModelsWorkspace />)).toContain('>Mac Studio<');
    Object.assign(state, { computers: [] });
    expect(renderToStaticMarkup(<ModelsWorkspace />)).not.toContain('role="radiogroup"');
  });
  it('guides only someone with no local model and no local server of their own', () => {
    const engine = { enabled: true, kind: 'llamacpp' } as const;
    expect(guideFirstModel([engine], [])).toBe(true);
    expect(guideFirstModel([engine, { enabled: true, kind: 'anthropic' }], [])).toBe(true);
    expect(guideFirstModel([engine], [{ id: 'borrowed from Ollama' }])).toBe(false);
    expect(guideFirstModel([{ enabled: true, kind: 'ollama' }], [])).toBe(false);
    expect(guideFirstModel([{ enabled: false, kind: 'lmstudio' }], [])).toBe(true);
  });
});
