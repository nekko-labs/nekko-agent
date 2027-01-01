import { describe, expect, it, vi } from 'vitest';
import '../tests/browserGlobals.js';
import { liveStore } from '../tests/liveStore.js';
import { chatSession, composerBox, renderChatPane, withProvider } from '../tests/renderChatPane.js';
import { saveDraft } from '../composerDrafts.js';

vi.mock('../store.js', (original) => liveStore(original as never));
vi.mock('../liveRuns.js', async (original) => ({ ...(await original<object>()), useLiveRun: () => undefined }));
vi.mock('../useGitStatus.js', () => ({ useGitStatus: () => null }));
import { terminalStatus } from './CommandWall.js';

/** A chat with something in its box: Send is there only then. */
const typed = () => {
  const session = chatSession();
  saveDraft(session.id, { text: 'Fix the bug', images: [], videos: [] });
  return session;
};

describe('a composer in every wall window (#1317)', () => {
  it('puts + then the model and Mode on the bar, with no footer row and an arrow Send', () => {
    withProvider();
    const html = renderChatPane(typed(), { commandCenter: true, surface: 'full' });
    expect(html).toContain('data-wall-composer="true"');
    expect(html).not.toContain('data-resting');
    const bar = html.slice(html.indexOf('class="composer-bar'));
    const plus = bar.indexOf('aria-label="Add a photo, video, file, folder, or skill"');
    const foot = bar.indexOf('data-composer-foot');
    expect(plus).toBeGreaterThan(-1);
    expect(foot).toBeGreaterThan(plus);
    expect(bar.slice(foot)).toContain('aria-haspopup="listbox"');
    expect(bar.slice(foot)).toContain('data-chat-mode-button');
    // Model and folder no longer repeat in a footer under the composer, and no strip sits above the editor.
    expect(html).not.toContain('data-agent-footer-controls');
    expect(html).not.toContain('class="flex flex-wrap items-center gap-1 border-b border-line px-2 py-1"');
    expect(html).toContain('wall-send');
    expect(html).not.toContain('send-avatar');
  });

  it.each([{}, { commandCenter: true }, { surface: 'composer' as const }])('uses one borderless send/stop slot without standalone Automate: %j', (props) => {
    withProvider();
    const html = renderChatPane(typed(), props);
    expect(html.match(/data-composer-action="send"/g)).toHaveLength(1);
    expect(html).toContain('composer-action');
    expect(html).not.toContain('data-composer-action="stop"');
    expect(html).not.toContain('Automate: schedule, repeat, or run in the background');
    expect(html).not.toContain('data-composer-automate');
  });

  it.each([{}, { commandCenter: true }, { surface: 'composer' as const }])('offers dictation and Talk, not Send, while the box is empty: %j', (props) => {
    withProvider();
    const empty = renderChatPane(chatSession(), props);
    expect(empty).toContain('aria-label="Start listening"');
    expect(empty.match(/data-composer-action="talk"/g)).toHaveLength(1);
    expect(empty).not.toContain('data-composer-action="send"');
    const withText = renderChatPane(typed(), props);
    expect(withText).toContain('aria-label="Start listening"');
    expect(withText).not.toContain('data-composer-action="talk"');
  });

  it('offers dictation alone in an empty Photo chat, which has no spoken reply', () => {
    withProvider();
    const html = renderChatPane(chatSession({ chatType: 'image' }));
    expect(html).toContain('aria-label="Start listening"');
    expect(html).not.toMatch(/data-composer-action="(talk|send)"/);
  });

  it('writes the context count above its bar', () => {
    withProvider();
    const box = composerBox(renderChatPane(chatSession()));
    expect(box).toMatch(/data-context-meter="true"[^>]*><span[^>]*>[\d.]+k?( \/ ~?[\d.]+[km])?<\/span><span[^>]*data-context-meter-bar/);
  });

  it('keeps the Agent tab send avatar', () => {
    withProvider();
    const agentTab = renderChatPane(typed());
    expect(agentTab).not.toContain('data-wall-composer');
    expect(agentTab).toContain('send-avatar');
  });

  it('shows a terminal as Nekko: asleep while the shell is open, done or failed once it exits', () => {
    expect(terminalStatus({ running: true })).toBe('idle');
    expect(terminalStatus({ running: false, exitCode: 0 })).toBe('done');
    expect(terminalStatus({ running: false })).toBe('done');
    expect(terminalStatus({ running: false, exitCode: 2 })).toBe('error');
  });
});
