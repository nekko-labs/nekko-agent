import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../tests/browserGlobals.js';
import { liveStore } from '../tests/liveStore.js';
import { chatSession, composerBox, renderChatPane, withProvider } from '../tests/renderChatPane.js';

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

describe('composer effort and the Mode row', () => {
  for (const cleanStart of [false, true]) for (const props of [{}, { commandCenter: true }, { surface: 'composer' as const }]) {
    it(`keeps one Mode row for new=${cleanStart}, ${JSON.stringify(props)}`, () => {
      mode.expert = true;
      const out = composerBox(renderChatPane(chatSession({ messages: cleanStart ? [] : chatSession().messages }), { ...props, cleanStart }));
      expect(out.match(/data-composer-mode-row/g)).toHaveLength(1);
      expect(out.match(/data-chat-mode-button/g)).toHaveLength(1);
      // Prompt suggestions are gone: nothing draws in their slot, even with every piece on.
      expect(out).not.toContain('data-prompt-suggestions');
      expect(out).not.toContain('data-composer-suggestions');
      const row = out.slice(out.indexOf('data-composer-mode-row'));
      if ('commandCenter' in props) {
        expect(row.indexOf('class="context-bar')).toBeGreaterThan(row.indexOf('data-chat-mode-button'));
        expect(out.match(/class="context-bar/g)).toHaveLength(1);
      }
      // Approvals are one of Mode's options, so no separate approvals chip beside it.
      expect(out).not.toContain('data-asks-first');
      expect(out).not.toContain('composer-folders');
      expect(out).not.toContain('data-run-on=');
    });
  }
  it('shows the Configurations chip with the default pieces, with no switch to turn it on', () => {
    const out = box();
    expect(out.match(/data-chat-mode-button/g)).toHaveLength(1);
    expect(out).not.toContain('data-asks-first');
  });
  it('shows effort as a bar inside the model chip, with no label of its own, like the phone', () => {
    const out = box();
    expect(out).toContain('data-composer-foot');
    const chip = out.slice(out.indexOf('aria-haspopup="listbox"'));
    expect(chip.indexOf('data-effort-gauge')).toBeGreaterThan(-1);
    expect(chip.indexOf('data-effort-gauge')).toBeLessThan(chip.indexOf('data-model-chip-name'));
    expect(out).toContain('Effort Unavailable,');
    expect(out).not.toContain('class="effort-slider');
    expect(out).not.toMatch(/<span>Effort<\/span>/);
    expect(out).not.toContain('data-composer-suggestions');
    const row = out.slice(out.indexOf('data-composer-mode-row'));
    expect(row.match(/class="context-bar/g)).toHaveLength(1);
  });
});
