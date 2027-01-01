import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// Mock heavy deps that are not needed for static rendering.
vi.mock('../../store.js', () => ({ useStore: Object.assign(() => ({ terminals: [] }), { getState: () => ({ terminals: [], pushToast: vi.fn(), openTerminalPane: vi.fn() }) }) }));
vi.mock('../HighlightedCode.js', () => ({ HighlightedCode: ({ text }: { text: string }) => <code>{text}</code> }));
vi.mock('../../agentWatches.js', () => ({ WatchSessionContext: React.createContext('s1') }));
vi.mock('../ChatCodeRun.js', () => ({ ChatCodeRun: React.createContext(null) }));
vi.mock('./ActivityGroup.js', () => ({ LeadDots: () => <span data-lead-dots /> }));
vi.mock('../../suggestedCommands.js', () => ({
  terminalText: (raw: string) => raw.replace(/\x1b\[.*?m/g, ''),
  sharedOutputMessage: (text: string) => `\`\`\`\n${text}\n\`\`\``,
}));

import { ToolShellCard, isShellTool, liveTerminalRows } from './ToolShellCard.js';
import { WholeOutputContext } from './RestOfOutput.js';
import { ChatCodeRun } from '../ChatCodeRun.js';

const call = (id = 'c1', name = 'Bash', command = 'npm test') => ({
  id,
  name,
  input: { command },
});

const result = (output: string, isError = false) => ({ toolCallId: 'c1', output, isError });

it('offers the remaining shell output only for a completed, cut result', () => {
  const render = (live: boolean, truncated: boolean) => renderToStaticMarkup(
    <WholeOutputContext.Provider value={async () => {}}>
      <ToolShellCard call={call()} live={live} result={{ ...result('partial'), truncated }} />
    </WholeOutputContext.Provider>,
  );
  expect(render(false, true)).toContain('Show all');
  expect(render(false, false)).not.toContain('Show all');
  expect(render(true, true)).not.toContain('Show all');
});

describe('isShellTool', () => {
  it.each(['bash', 'Bash', 'BASH', 'powershell', 'start_process', 'functions.bash'])(
    'matches shell tool %s',
    (name) => expect(isShellTool(name)).toBe(true),
  );
  it.each(['read_file', 'edit_file', 'glob', 'write_file', 'Monitor'])(
    'rejects non-shell tool %s',
    (name) => expect(isShellTool(name)).toBe(false),
  );
});

describe('live card', () => {
  it('renders xterm host div', () => {
    const html = renderToStaticMarkup(<ToolShellCard call={call()} live />);
    expect(html).toContain('data-shell-xterm');
  });

  it('shows lead dots while running', () => {
    const html = renderToStaticMarkup(<ToolShellCard call={call()} live />);
    expect(html).toContain('data-lead-dots');
  });

  it('shows Stop turn button for native bash (no task id)', () => {
    const html = renderToStaticMarkup(<ToolShellCard call={call()} live />);
    expect(html).toContain('Stop turn');
    expect(html).not.toContain('Stop task');
    expect(html).not.toContain('Background');
  });

  it('keeps the entire command in a keyboard-accessible preview', () => {
    const command = Array.from({ length: 12 }, (_, i) => `echo ${i}`).join('\n');
    const html = renderToStaticMarkup(<ToolShellCard call={call('c1', 'Bash', command)} live />);
    expect(html).toContain('tabindex="0" role="region" aria-label="Shell command"');
    expect(html).toContain(command);
  });

  it('does not show static output pre block while running', () => {
    const html = renderToStaticMarkup(<ToolShellCard call={call()} result={result('3 passed')} live />);
    expect(html).not.toContain('<pre');
  });
});

describe('settled card', () => {
  it('shows static output', () => {
    const html = renderToStaticMarkup(
      <ToolShellCard call={call()} result={result('all tests passed')} live={false} />,
    );
    expect(html).toContain('all tests passed');
    expect(html).toContain('<pre');
  });

  it('shows our done glyph on success', () => {
    const html = renderToStaticMarkup(
      <ToolShellCard call={call()} result={result('ok')} live={false} />,
    );
    expect(html).toContain('aria-label="Done"');
    expect(html).not.toContain('Stopped on an error');
  });

  it('shows our error glyph on failure', () => {
    const html = renderToStaticMarkup(
      <ToolShellCard call={call()} result={result('exit 1', true)} live={false} failed />,
    );
    expect(html).toContain('aria-label="Stopped on an error"');
  });

  it('does not show xterm while settled', () => {
    const html = renderToStaticMarkup(
      <ToolShellCard call={call()} result={result('done')} live={false} />,
    );
    expect(html).not.toContain('data-shell-xterm');
  });

  it('does not show lead dots after done', () => {
    const html = renderToStaticMarkup(
      <ToolShellCard call={call()} result={result('done')} live={false} />,
    );
    expect(html).not.toContain('data-lead-dots');
  });
});

describe('share output', () => {
  it('shows Share button when output is available and share fn is provided', () => {
    const share = vi.fn();
    const html = renderToStaticMarkup(
      <ChatCodeRun.Provider value={{ sessionId: 's1', share }}>
        <ToolShellCard call={call()} result={result('3 passed')} live={false} />
      </ChatCodeRun.Provider>,
    );
    expect(html).toContain('Share');
  });

  it('does not show Share button when no share fn in context', () => {
    const html = renderToStaticMarkup(
      <ChatCodeRun.Provider value={{ sessionId: 's1' }}>
        <ToolShellCard call={call()} result={result('output')} live={false} />
      </ChatCodeRun.Provider>,
    );
    // Share button should not appear if share fn is absent.
    expect(html).not.toContain('>Share<');
  });
});

describe('call id scoping', () => {
  it('renders data-call-id attribute for event filtering', () => {
    const html = renderToStaticMarkup(<ToolShellCard call={call('my-call-id')} live />);
    expect(html).toContain('data-call-id="my-call-id"');
  });
});

describe('live terminal rows', () => {
  it('takes no room before the first line', () => {
    expect(liveTerminalRows('')).toEqual({ rows: 0, padded: false });
    expect(liveTerminalRows('\r\n\n')).toEqual({ rows: 0, padded: false });
    expect(liveTerminalRows('\x1b[0m')).toEqual({ rows: 0, padded: false });
  });

  it('grows one row per line, padded under the last', () => {
    expect(liveTerminalRows('one')).toEqual({ rows: 1, padded: true });
    expect(liveTerminalRows('one\r\ntwo\r\nthree')).toEqual({ rows: 3, padded: true });
  });

  it('counts the empty row the cursor waits on after a final newline', () => {
    expect(liveTerminalRows('one\n')).toEqual({ rows: 2, padded: false });
    expect(liveTerminalRows('one\r\ntwo\r\nthree\r\n')).toEqual({ rows: 4, padded: false });
  });

  it('stops growing at five rows, with or without a trailing newline', () => {
    const long = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
    expect(liveTerminalRows(long).rows).toBe(5);
    expect(liveTerminalRows(`${long}\n`).rows).toBe(5);
  });

  it('renders a running card with no output at no height', () => {
    const html = renderToStaticMarkup(<ToolShellCard call={call()} live />);
    expect(html).toContain('height:0');
  });
});

describe('card surface', () => {
  it('keeps the terminal surface once the command ends, without the raised shadow', () => {
    const html = renderToStaticMarkup(<ToolShellCard call={call()} result={result('ok')} live={false} />);
    expect(html).toContain('bg-surface-2');
    expect(html).not.toContain('shadow-(--shadow-md)');
  });

  it('is raised while the command runs', () => {
    const html = renderToStaticMarkup(<ToolShellCard call={call()} live />);
    expect(html).toContain('bg-surface-2');
    expect(html).toContain('shadow-(--shadow-md)');
  });
});

it('marks a denial as blocked instead of an exit error', () => {
  const denied = result('Blocked by a guardrail rule (Unsafe delete).', true);
  const html = renderToStaticMarkup(<ToolShellCard call={call()} result={denied} live={false} failed />);
  expect(html).toContain('>Blocked<');
  expect(html).not.toContain('Stopped on an error');
});
