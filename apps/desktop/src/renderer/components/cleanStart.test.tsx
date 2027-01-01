import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../tests/browserGlobals.js';
import { liveStore } from '../tests/liveStore.js';
import { elementWidthMock, paneWidth } from '../tests/paneWidth.js';
import { chatSession, composerBox, renderChatPane, withProvider } from '../tests/renderChatPane.js';
import { loadWall, summary, windowBody } from '../tests/renderWall.js';
import { useStore } from '../store.js';

vi.mock('../store.js', (original) => liveStore(original as never));
vi.mock('../liveRuns.js', async (original) => ({ ...(await original<object>()), useLiveRun: () => undefined }));
vi.mock('./agent-console/useElementWidth.js', (original) => elementWidthMock(original));

const empty = (patch: Parameters<typeof chatSession>[0] = {}) => chatSession({ messages: [], ...patch });
const isClean = (html: string) => html.includes('data-clean-start="true"');

beforeEach(() => {
  withProvider();
  // Wide enough that the Agent Monitor would show, so hiding it is the clean start's doing.
  paneWidth.value = 1200;
  useStore.setState({ planRailOpen: true, planRailOpenBySession: {} });
});

describe('wall clean start', () => {
  it('is asked for by the focused wall chat and every chat in dynamic (grid) mode', async () => {
    const wall = await loadWall();
    const two = { root: { id: 'r', dir: 'row', sizes: [0.5, 0.5], children: [{ id: 'a', kind: 'chat', refId: 'a' }, { id: 'b', kind: 'chat', refId: 'b' }] } as never };
    // Focus mode: only the hero asks for clean start; parked chats do not.
    const focus = wall.render({ ...two, layout: { mode: 'focus' }, hero: 'a' }, { sessions: [summary('a'), summary('b')] });
    expect(windowBody(focus, 'a')).toContain('data-clean-start="true"');
    expect(windowBody(focus, 'b')).toContain('data-clean-start="false"');
    // Dynamic (grid) mode: each window hosts its own composer, so each new chat
    // gets the same greeting + centred composer that focus mode shows.
    const grid = wall.render({ ...two, layout: { mode: 'grid' }, hero: 'a' }, { sessions: [summary('a'), summary('b')] });
    expect(windowBody(grid, 'a')).toContain('data-clean-start="true"');
    expect(windowBody(grid, 'b')).toContain('data-clean-start="true"');
  });

  it('lasts only while the chat is empty, on the full surface, with nothing needing the user', () => {
    expect(isClean(renderChatPane(empty(), { commandCenter: true, cleanStart: true }))).toBe(true);
    expect(isClean(renderChatPane(empty(), { commandCenter: true, cleanStart: false }))).toBe(false);
    expect(isClean(renderChatPane(chatSession(), { commandCenter: true, cleanStart: true }))).toBe(false);
    expect(isClean(renderChatPane(empty(), { commandCenter: true, cleanStart: true, surface: 'transcript' }))).toBe(false);
    expect(isClean(renderChatPane(empty(), { commandCenter: true, cleanStart: true, readOnly: true }))).toBe(false);
    // A new Photo chat opens the same way, with its greeting.
    const photo = renderChatPane(empty({ chatType: 'image' }), { commandCenter: true, cleanStart: true });
    expect(isClean(photo)).toBe(true);
    expect(photo).toContain('data-clean-start-greeting');
    // No provider yet: still the new chat screen, never the old setup welcome.
    useStore.setState({ providers: [] });
    const unset = renderChatPane(empty(), { commandCenter: true, cleanStart: true });
    expect(isClean(unset)).toBe(true);
    expect(unset).not.toContain('Bring your first agent to life');
    expect(isClean(renderChatPane(empty({ chatType: 'image' }), { commandCenter: true, cleanStart: true }))).toBe(true);
    // Nor does a pane outside the clean start show it.
    expect(renderChatPane(empty(), { cleanStart: false })).not.toContain('Set up my first agent');
  });

  it('hides the header, transcript, footer and monitor while on', () => {
    const clean = renderChatPane(empty(), { cleanStart: true });
    const normal = renderChatPane(empty(), { cleanStart: false });
    for (const [what, marker] of [['header', '<header'], ['transcript', 'data-transcript-scroll'], ['details', 'data-composer-details'], ['monitor', 'aria-label="Plan and sub-agents"']]) {
      expect(normal, what).toContain(marker);
      expect(clean, what).not.toContain(marker);
    }
    // The composer itself stays, centred.
    expect(clean).toContain('class="composer relative"');
    expect(clean).toMatch(/<section class="[^"]*\bclean-start justify-center\b/);
  });

  it('leads the bar with the chat\'s mode and puts the model and effort in the row under it, on every surface', () => {
    const clean = renderChatPane(empty(), { cleanStart: true });
    const normal = renderChatPane(empty(), { cleanStart: false });
    const wall = renderChatPane(empty(), { commandCenter: true, cleanStart: true });
    for (const [what, html] of [['new chat', clean], ['running chat', normal], ['wall', wall]] as const) {
      const box = composerBox(html);
      const bar = box.slice(box.indexOf('class="composer-bar'), box.indexOf('data-composer-mode-row'));
      const row = box.slice(box.indexOf('data-composer-mode-row'));
      expect(bar, what).toContain('data-composer-foot');
      expect(bar, what).toContain('data-chat-mode-trigger="multimodal"');
      expect(bar, what).not.toContain('aria-haspopup="listbox"');
      expect(row, what).toContain('aria-haspopup="listbox"');
      // Once, never a second copy in a row of its own.
      expect(html.match(/aria-haspopup="listbox"/g), what).toHaveLength(1);
      expect(html, what).not.toContain('data-clean-start-model');
      expect(html, what).not.toContain('data-composer-primary-row');
    }
    // Nothing under the box.
    const box = composerBox(clean);
    const after = clean.slice(clean.indexOf(box) + box.length);
    expect(after.slice(0, after.indexOf('</section>'))).not.toMatch(/<button/);
  });

  it('puts Run on between + and the mode, on the bar, once a computer is connected', () => {
    useStore.setState({ computers: [{ id: 'desk', name: 'Desktop', color: 1, state: 'online', route: 'lan', read: true, change: true }] } as never);
    const box = composerBox(renderChatPane(empty(), { cleanStart: true }));
    useStore.setState({ computers: [] });
    const at = ['class="composer-bar', 'data-run-on', 'data-chat-mode-trigger', 'data-composer-mode-row'].map((s) => box.indexOf(s));
    expect(Math.min(...at)).toBeGreaterThanOrEqual(0);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    // Only there, not in the row under it as well.
    expect(box.lastIndexOf('data-run-on')).toBeLessThan(at[2]);
  });

  it('unfolds Configurations inside the box for Voice, Photo and Video, never for Chat, at one height', () => {
    const panel = (patch: Parameters<typeof chatSession>[0]) => {
      const box = composerBox(renderChatPane(empty({ configurationsOpen: true, ...patch }), { cleanStart: false }));
      return { box, html: box.match(/<section class="config-panel"[^>]*>/)?.[0] ?? null };
    };
    expect(panel({}).html).toBeNull();
    const heights = new Set<string>();
    for (const patch of [
      { chatType: 'voice' as const, voiceParams: { task: 'narrate' as const } },
      { chatType: 'voice' as const, voiceParams: { task: 'voiceover' as const } },
      { chatType: 'voice' as const, voiceParams: { task: 'edit' as const } },
      { chatType: 'image' as const },
      { chatType: 'video' as const },
    ]) {
      const { box, html } = panel(patch);
      expect(html, patch.chatType).toContain('data-configurations-panel');
      // The panel's height comes from one design-system variable, never an inline style or a per-task class.
      expect(html).not.toContain('style=');
      heights.add(html!.replace(/data-configurations-panel="\w+"/, '').replace(/data-busy="true"\s*/, ''));
      // The chip sits in the row under the bar and says it is open.
      expect(box.slice(box.indexOf('data-composer-mode-row'))).toContain('data-configurations-open');
    }
    expect(heights.size).toBe(1);
    // Folded, the panel is gone and the chip is left.
    const folded = composerBox(renderChatPane(empty({ chatType: 'voice', configurationsOpen: false }), { cleanStart: false }));
    expect(folded).not.toContain('data-configurations-panel');
    expect(folded).toContain('data-configurations-trigger="voice"');
  });

  it('has no group and tags button in the composer (#4851)', () => {
    for (const html of [renderChatPane(empty(), { cleanStart: true }), renderChatPane(empty(), { cleanStart: false }), renderChatPane(empty(), { commandCenter: true, cleanStart: true })]) {
      expect(html).not.toContain('data-chat-group-tag-button');
      expect(html).not.toContain('aria-label="Group and tags"');
    }
  });
});
