import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../tests/browserGlobals.js';
import { liveStore } from '../tests/liveStore.js';
import { chatSession, composerBox, renderChatPane, withProvider } from '../tests/renderChatPane.js';
import { useStore } from '../store.js';

// `expert` stands for every piece turned on in What shows; off is the defaults.
const mode = vi.hoisted(() => ({ expert: false }));
vi.mock('../store.js', (original) => liveStore(original as never));
vi.mock('../liveRuns.js', async (original) => ({ ...(await original<object>()), useLiveRun: () => undefined }));
vi.mock('../simpleMode.js', async (original) => {
  const { everyPieceOn, simpleShown } = await import('@nekko-agent/shared');
  return { ...(await original<object>()), useShown: (id: string) => simpleShown(id, mode.expert ? everyPieceOn() : {}) };
});

beforeEach(() => {
  withProvider();
  useStore.setState({ settings: { workspaces: [{ id: 'code', name: 'code', path: 'C:/fixture/code' }, { id: 'docs', name: 'docs', path: 'C:/fixture/docs' }] } as never, sessions: [] });
});

describe('folder and computer choices live in Configurations (#5377)', () => {
  for (const expert of [false, true]) for (const cleanStart of [false, true]) {
    it.each([{}, { commandCenter: true }, { surface: 'composer' as const }])(`keeps the attachment menu without location chips, expert=${expert}, new=${cleanStart}: %j`, (props) => {
      mode.expert = expert;
      const session = chatSession({ messages: cleanStart ? [] : chatSession().messages, workspaceId: 'code', supportingWorkspaceIds: ['docs'] });
      const html = renderChatPane(session, { ...props, cleanStart });
      const box = composerBox(html);
      expect(box).not.toContain('aria-label="Environment:');
      expect(box).not.toContain('data-run-on=');
      expect(box).toMatch(/class="composer-bar[^"]*"><div class="relative/);
      const plus = box.indexOf('aria-label="Add a photo, video, file, folder, or skill"');
      expect(plus).toBeGreaterThan(-1);
      expect(html).not.toContain('aria-label="Primary folder:');
      expect(box).not.toContain('mode-folders');
    });
  }
  it('does not add an empty chip when no folder is selected', () => {
    useStore.setState({ settings: { workspaces: [] } as never });
    const box = composerBox(renderChatPane(chatSession({ messages: [] }), { cleanStart: true, commandCenter: true }));
    expect(box).not.toContain('aria-label="Environment: none"');
    expect(box).not.toContain('No folder');
  });
});
