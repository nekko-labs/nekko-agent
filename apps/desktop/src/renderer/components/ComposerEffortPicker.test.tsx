import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../tests/browserGlobals.js';
import { liveStore } from '../tests/liveStore.js';
import { chatSession, composerBox, renderChatPane, withProvider } from '../tests/renderChatPane.js';
vi.mock('./PromptAnalyzer.js', () => ({ PromptAnalyzer: () => 'Prompt suggestions test control' }));

// `expert` stands for every piece turned on in What shows; off is the defaults.
const mode = vi.hoisted(() => ({ expert: false }));
vi.mock('../store.js', (original) => liveStore(original as never));
vi.mock('../liveRuns.js', async (original) => ({ ...(await original<object>()), useLiveRun: () => undefined }));
vi.mock('../simpleMode.js', async (original) => {
  const { everyPieceOn, simpleShown } = await import('@nekko-agent/shared');
  return { ...(await original<object>()), useShown: (id: string) => simpleShown(id, mode.expert ? everyPieceOn() : {}) };
});

beforeEach(() => { mode.expert = false; withProvider(); });
const box = () => composerBox(renderChatPane(chatSession(), { commandCenter: true }));
const suggestionClasses = (html: string) =>
  html.match(/<div class="([^"]*)" data-composer-suggestions=/)?.[1].split(/\s+/);

describe('composer effort and suggestions', () => {
  for (const cleanStart of [false, true]) for (const props of [{}, { commandCenter: true }, { surface: 'composer' as const }]) {
    it(`keeps one Mode/Suggestions row for new=${cleanStart}, ${JSON.stringify(props)}`, () => {
      mode.expert = true;
      const out = composerBox(renderChatPane(chatSession({ messages: cleanStart ? [] : chatSession().messages }), { ...props, cleanStart }));
      expect(out.match(/data-composer-mode-row/g)).toHaveLength(1);
      expect(out.match(/data-chat-mode-button/g)).toHaveLength(1);
      expect(out.match(/data-composer-suggestions/g)).toHaveLength(1);
      const row = out.slice(out.indexOf('data-composer-mode-row'));
      expect(row.indexOf('data-chat-mode-button')).toBeLessThan(row.indexOf('data-composer-suggestions'));
      if ('commandCenter' in props) {
        expect(row).toMatch(/class="ml-auto [^"]*"><div class="composer-suggestions [^"]*" data-composer-suggestions=/);
        expect(row.indexOf('class="context-bar')).toBeGreaterThan(row.indexOf('data-composer-suggestions'));
        expect(out.match(/class="context-bar/g)).toHaveLength(1);
      } else {
        expect(suggestionClasses(row)).toEqual(expect.arrayContaining(['composer-suggestions', 'ml-auto', 'shrink-0']));
      }
      // Approvals are one of Mode's options, so no separate approvals chip beside it.
      expect(out).not.toContain('data-asks-first');
      // The folder sits on this bottom row, before Mode, and no longer on the bar.
      expect(row.indexOf('composer-folders')).toBeGreaterThan(-1);
      expect(row.indexOf('composer-folders')).toBeLessThan(row.indexOf('data-chat-mode-button'));
      expect(out.slice(0, out.indexOf('data-composer-mode-row'))).not.toContain('composer-folders');
    });
  }
  it('shows effort as a gauge inside the model chip, with no label of its own, like the phone', () => {
    const out = box();
    expect(out).toContain('data-composer-foot');
    const chip = out.slice(out.indexOf('aria-haspopup="listbox"'));
    expect(chip.indexOf('data-effort-gauge')).toBeLessThan(chip.indexOf('data-model-chip-name'));
    expect(out).toContain('Reasoning effort: Unavailable');
    expect(out).not.toContain('class="effort-slider');
    expect(out).not.toMatch(/<span>Effort<\/span>/);
    expect(out).not.toContain('data-composer-suggestions');
    expect(out).not.toContain('Prompt suggestions test control');
    const row = out.slice(out.indexOf('data-composer-mode-row'));
    expect(row.match(/class="context-bar/g)).toHaveLength(1);
  });
  it('keeps new-chat Suggestions between Mode and the context meter without repeating the control', () => {
    mode.expert = true;
    const out = composerBox(renderChatPane(chatSession({ messages: [] }), { commandCenter: true, cleanStart: true }));
    expect(out.match(/data-composer-suggestions/g)).toHaveLength(1);
    expect(out.indexOf('class="context-bar')).toBeGreaterThan(out.indexOf('data-composer-suggestions'));
    expect(out.indexOf('data-composer-suggestions')).toBeGreaterThan(out.indexOf('data-composer-mode-row'));
    expect(out.indexOf('data-composer-suggestions')).toBeGreaterThan(out.indexOf('data-composer-action'));
  });
  it('puts the draft analyzer in the Mode row below the action bar in Expert', () => {
    mode.expert = true;
    const out = box();
    expect(out).toContain('data-composer-suggestions');
    expect(out).toContain('Prompt suggestions test control');
    expect(out.indexOf('data-composer-suggestions')).toBeGreaterThan(out.indexOf('data-composer-foot'));
    expect(out.indexOf('data-composer-suggestions')).toBeGreaterThan(out.indexOf('data-composer-action'));
    expect(out.slice(0, out.indexOf('data-composer-suggestions'))).not.toContain('Prompt suggestions test control');
    const chat = composerBox(renderChatPane(chatSession()));
    expect(chat.indexOf('data-composer-suggestions')).toBeGreaterThan(chat.indexOf('composer-bar'));
    expect(chat.indexOf('data-composer-suggestions')).toBeGreaterThan(chat.indexOf('data-composer-action'));
  });
});
