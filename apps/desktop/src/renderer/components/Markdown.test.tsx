import { describe, expect, it, vi } from 'vitest';
import { imageSource } from './ImageSource.js';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatCodeRun } from './ChatCodeRun.js';
import { Markdown, MarkdownSandbox, markdownSegments, renderWhole, safeHref, linkContextActions } from './Markdown.js';
import { MarkdownRefs } from './ReplyRefChips.js';

const browser = vi.hoisted(() => vi.fn());
const hypergate = vi.hoisted(() => ({ info: null as null | { port: number }, open: vi.fn() }));
vi.mock('../store.js', () => {
  const state = () => ({ openBrowserPane: browser, openHypergatePane: hypergate.open, hypergate: hypergate.info });
  return { useStore: Object.assign((pick: (s: unknown) => unknown) => pick(state()), { getState: state }) };
});

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} />);

describe('topics', () => {
  const topics = (text: string, askTail = false) => renderToStaticMarkup(<Markdown text={text} topics askTail={askTail} />);

  it('draws a named topic as a header, with the words after the label under it', () => {
    const out = topics('**Next step**: merge it\nonce CI is green.');
    expect(out).toContain('data-topic="next"');
    expect(out).toContain('role="heading"');
    expect(out).not.toContain('<strong>');
    expect(out).toMatch(/Next step<\/div><p[^>]*>merge it<br\/>once CI is green\.<\/p>/);
  });

  it('reads headings and keeps the block after them', () => {
    const out = topics('## Open questions\n\n- Which one?');
    expect(out).toContain('data-topic="question"');
    expect(out).toContain('<li');
  });

  it('leaves other text, code and untagged Markdown as they were', () => {
    expect(topics('## Installation\n\n**Important**: read this.')).not.toContain('data-topic');
    expect(topics('```md\n**Next step**: in a fence\n```')).not.toContain('data-topic');
    expect(html('**Next step**: a user typed this')).not.toContain('data-topic');
  });

  it('gives a closing question its header only when asked, and only once', () => {
    expect(topics('All green.\n\nOpen the PR?')).not.toContain('data-topic');
    const out = topics('All green.\n\nOpen the PR?', true);
    expect(out.match(/data-topic="question"/g)).toHaveLength(1);
    expect(out.indexOf('All green.')).toBeLessThan(out.indexOf('data-topic'));
    expect(topics('**Question**\n\nOpen the PR?', true).match(/data-topic=/g)).toHaveLength(1);
  });
});

describe('file:// links', () => {
  it('open the decoded local path in the file pane, and network shares stay inert', () => {
    expect(html('[Report](file:///C:/My%20Docs/report.md)')).toContain('title="Open C:/My Docs/report.md"');
    expect(html('[Notes](file:///home/me/notes.md)')).toContain('title="Open /home/me/notes.md"');
    const share = html('[Share](file://server/share/a.md)');
    expect(share).not.toContain('<button');
    expect(share).not.toContain('href=');
  });
});

describe('remote images', () => {
  it('render as host-loaded cards, never as a remote <img src>', () => {
    const out = html('Here it is:\n\n![Wall mount](https://hamilex.example/a.jpeg)');
    expect(out).toContain('data-remote-image="https://hamilex.example/a.jpeg"');
    expect(out).not.toMatch(/<img[^>]+src="https?:/);
    expect(out).toContain('Wall mount');
  });
  it('limits remembered choices to an exact HTTPS host and port', () => {
    expect(imageSource('https://WWW.Example.org:443/a')).toBe('www.example.org');
    expect(imageSource('https://example.org:8443/b')).toBe('example.org:8443');
    expect(imageSource('http://example.org')).toBeNull();
    expect(imageSource('https://person@example.org')).toBeNull();
  });

  it('shows a single source line below a manual Load image button', () => {
    const out = html('![Wall mount](https://hamilex.example/a.jpeg)');
    expect(out).toContain('data-state="blocked"');
    expect(out).toMatch(/>Load image<.*>From hamilex\.example</);
    expect(out).toMatch(/>Load image<.*role="group" aria-labelledby="([^"]+)".*id="\1"[^>]*>Automatically load images from this source\?<.*>Always load<.*>Ignore</);
    expect(out).not.toContain('Not from a search');
    expect(out).not.toContain('Loading it contacts');
  });
  it('lets document previews choose auto-load without changing chat', () => {
    const text = '![A](https://x.example/a.png)\n![B](https://x.example/b.png)';
    expect(renderToStaticMarkup(<Markdown text={text} doc autoLoadImages />)).not.toContain('>Load image<');
    expect(renderToStaticMarkup(<Markdown text={text} doc autoLoadImages={false} />).match(/>Load image</g)).toHaveLength(2);
    expect(renderToStaticMarkup(<Markdown text={text} autoLoadImages />).match(/>Load image</g)).toHaveLength(2);
  });
  it('groups separated photos without crossing captions', () => {
    const out = html('![a](https://x.example/a)\n\n![b](https://x.example/b)\n\nCaption\n\n![c](https://x.example/c)');
    expect(out).toContain('aria-label="2 photos"');
    expect(out.match(/data-remote-image=/g)).toHaveLength(3);
  });
  it('group lines of nothing but photos into one gallery', () => {
    const out = html('![a](https://x.example/1.png)\n![b](https://x.example/2.png) ![c](https://x.example/3.png)');
    expect(out).toContain('aria-label="3 photos"');
    expect(out.match(/data-remote-image=/g)).toHaveLength(3);
  });
  it('keep a lone photo, or photos inside prose, inline', () => {
    expect(html('![a](https://x.example/1.png)')).not.toContain('photos"');
    expect(html('Look ![a](https://x.example/1.png) and ![b](https://x.example/2.png)')).not.toContain('photos"');
  });
  it('refuse non-http schemes', () => {
    const out = html('![x](javascript:alert(1)) ![y](data:image/svg+xml,<svg/onload=alert(1)>)');
    expect(out).not.toContain('data-remote-image');
    expect(out).not.toContain('<img');
  });
});

describe('Markdown', () => {
  it('normalizes link targets and encodes HTML metacharacters from edited DOM text', () => {
    const target = 'https://example.com/?label=<img src=x onerror=alert(1)>&quote="\'`';
    const safe = safeHref(target);
    expect(safe).not.toBeNull();
    expect(safe).not.toMatch(/[<>"'`]/);
    const out = html(`[safe](${target.replace(/ /g, '%20')})`);
    expect(out).not.toContain('<img');
    expect(out).not.toContain('<script');
  });
  it('routes safe link menu actions to external browser, in-app browser and clipboard', () => {
    const openPath = vi.fn();
    const writeText = vi.fn();
    vi.stubGlobal('window', { nekko: { openPath } });
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    try {
      const url = 'https://github.com/nekko-labs/nekko-agent/pull/309';
      const actions = linkContextActions(url);
      expect(actions.map((a) => a.label)).toEqual(['Open in external browser', 'Open in in-app browser', 'Copy link']);
      actions.forEach((a) => a.run());
      expect(openPath).toHaveBeenCalledWith(url);
      expect(browser).toHaveBeenCalledWith(url);
      expect(writeText).toHaveBeenCalledWith(url);
      expect(linkContextActions('javascript:alert(1)')).toEqual([]);
      expect(linkContextActions('mailto:test@example.com').map((a) => a.label)).not.toContain('Open in in-app browser');
    } finally { vi.unstubAllGlobals(); }
  });
  it('shows compact cards inline without mounting any remote content before a click', () => {
    const out = html('Try [Spinner](https://css-loaders.com/spinner/) or [Thumbs](https://www.dicebear.com/styles/thumbs/), then read on.');
    expect(out.match(/class="md-link-card"/g)).toHaveLength(2);
    expect(out).toContain('href="https://css-loaders.com/spinner/"');
    expect(out).toContain('>Spinner</span><bdi class="md-link-card-host">css-loaders.com</bdi>');
    expect(out).toContain('aria-expanded="false" aria-label="Show live preview of https://css-loaders.com/spinner/"');
    expect(out).not.toMatch(/<(iframe|img|object|embed|link)\b/);
    expect(out).toMatch(/Try <span class="md-link-card".*<\/span> or <span class="md-link-card".*<\/span>, then read on\./s);
    expect(html('[bad](javascript:alert(1))')).not.toContain('md-link-card');
  });
  it('shows bare URLs once and leaves document and local file links unchanged', () => {
    const url = 'https://example.com/docs';
    const bare = html(url);
    expect(bare).toContain(`>${url}</span>`);
    expect(bare).not.toContain('md-link-card-host');
    const doc = renderToStaticMarkup(<Markdown text={`[Guide](${url})`} doc />);
    expect(doc).toContain('>Guide</a>');
    expect(doc).not.toContain('md-link-card');
    expect(html('[Report](file:///home/me/report.md)')).not.toContain('md-link-card');
  });
  it('renders the reported GitHub PR reply as a labeled link', () => {
    const out = html('Yes—the GitHub integration is in [PR #309](https://github.com/nekko-labs/nekko-agent/pull/309). It’s an open draft with passing checks, not merged or verified against a live GitHub installation.');
    expect(out).toContain('href="https://github.com/nekko-labs/nekko-agent/pull/309"');
    expect(out).not.toContain('[PR #309]');
  });
  it('draws PR links as status chips, without a site preview', () => {
    const out = html('Merged in [#1663](https://github.com/nekko-labs/nekko-agent/pull/1663) and https://github.com/nekko-labs/nekko-agent/pull/1662');
    expect(out.match(/class="pr-link-chip /g)).toHaveLength(2);
    expect(out).toContain('data-pr-status="unknown"');
    expect(out).toContain('>#1663</span>');
    expect(out).toContain('>nekko-agent#1662</span>');
    expect(out).not.toContain('md-link-card');
  });
  it('draws issue links as issue chips beside PR chips, without a site preview', () => {
    const out = html('Then [PR #3227](https://github.com/nekko-labs/nekko-agent/pull/3227), linked to [issue #3226](https://github.com/nekko-labs/nekko-agent/issues/3226) and https://github.com/nekko-labs/nekko-agent/issues/12');
    expect(out.match(/class="pr-link-chip /g)).toHaveLength(3);
    expect(out.match(/data-issue-state="unknown"/g)).toHaveLength(2);
    expect(out).toContain('>issue #3226</span>');
    expect(out).toContain('>nekko-agent#12</span>');
    expect(out).not.toContain('md-link-card');
    // The issue list and an issue's sub-pages are ordinary links.
    expect(html('[all](https://github.com/nekko-labs/nekko-agent/issues)')).toContain('md-link-card');
    expect(html('[x](https://github.com/a/b/issues/12/linked_closing_reference)')).toContain('md-link-card');
  });
  it('shows a pointer over every chat link, file links included', () => {
    const out = html('[site](https://example.com) and [#1](https://github.com/a/b/pull/1)');
    expect(out.match(/<a [^>]*class="[^"]*cursor-pointer/g)).toHaveLength(2);
    const file = renderToStaticMarkup(<Markdown text="[completionExit.ts](C:\\repo\\completionExit.ts)" />);
    expect(file).toMatch(/<button type="button" class="[^"]*cursor-pointer/);
  });
  it('renders links nested inside emphasis without losing surrounding links', () => {
    const out = html('**[PR #309](https://github.com/nekko-labs/nekko-agent/pull/309)** and *[docs](https://example.com/docs)* then [next](https://example.com/next)');
    expect(out.match(/href=/g)).toHaveLength(3);
    expect(out).not.toContain('[PR #309]');
  });

  it('turns a dashed run glued to a sentence into a real list', () => {
    // The shape people actually type into the composer: a lead-in line with no
    // blank line before the dashes.
    const out = html('Nekko Agent project.\n- first thing\n- second thing');
    expect(out).toContain('<p dir="auto">Nekko Agent project.</p>');
    expect(out.match(/<li dir="auto">/g)).toHaveLength(2);
    expect(out).toContain('<li dir="auto">first thing</li>');
    expect(out).toContain('list-style-type:disc');
  });

  it('nests deeper-indented items under the item above', () => {
    const out = html('- top\n  - child\n  - sibling\n- next top');
    expect(out).toContain('list-style-type:circle');
    // One outer list with two top-level items, one inner list with two.
    expect(out.match(/<ul/g)).toHaveLength(2);
    expect(out.match(/<li dir="auto">/g)).toHaveLength(4);
  });

  it('keeps single newlines inside a paragraph as line breaks', () => {
    expect(html('one\ntwo')).toContain('one<br/>two');
  });

  it('starts a new list when a numbered run follows a bulleted one', () => {
    const out = html('- bullet\n1. number');
    expect(out).toContain('<ul');
    expect(out).toContain('<ol');
  });

  it('keeps a numbered list one list when its items are separated by blank lines', () => {
    const out = html('1. first\n\n2. second\n\n3. third');
    expect(out.match(/<ol/g)).toHaveLength(1);
    expect(out.match(/<li dir="auto">/g)).toHaveLength(3);
  });

  it('keeps bold lead-in items in one list under a bold header', () => {
    const out = html('**Improvements, in priority order**\n\n1. **One.** text\n\n2. **Two.** text\n\n3. **Three.** text');
    expect(out.match(/<ol/g)).toHaveLength(1);
    expect(out.match(/<li dir="auto">/g)).toHaveLength(3);
  });

  it('starts a numbered list at the number it was written with', () => {
    expect(html('3. third\n4. fourth')).toContain('start="3"');
  });

  it('keeps a bulleted list one list across blank lines', () => {
    expect(html('- a\n\n- b').match(/<ul/g)).toHaveLength(1);
  });

  it('still starts a new list at a bullet after a numbered item and a blank line', () => {
    const out = html('1. a\n\n- b');
    expect(out).toContain('<ol');
    expect(out).toContain('<ul');
  });

  it('ends a numbered list at a paragraph after a blank line', () => {
    expect(html('1. a\n\nplain text')).toMatch(/<\/ol><p[^>]*>plain text/);
  });

  it('renders numbered lists, headings, quotes and rules', () => {
    expect(html('1. first\n2. second')).toContain('<ol');
    expect(html('## Heading')).toContain('Heading');
    expect(html('> quoted')).toContain('<blockquote');
    expect(html('---')).toContain('<hr');
  });

  it('renders a pipe table with a body', () => {
    const out = html('| Item | Count |\n| --- | --- |\n| Alpha | 1 |');
    expect(out).toContain('<table');
    expect(out).toContain('<th');
    expect(out).toContain('Alpha');
  });

  it('uses compact clickable links in tables without changing rich links in prose', () => {
    const link = '[Cloudflare R2 Standard](https://developers.cloudflare.com/r2/pricing/)';
    const out = html(`| Source | Price |\n| :---: | ---: |\n| **${link}** | $18.32 |\n\n${link}`);
    const [table, prose] = out.split('</table>');
    expect(table).toContain('scope="col"');
    expect(table).toContain('text-center');
    expect(table).toContain('text-right');
    expect(table).toContain('href="https://developers.cloudflare.com/r2/pricing/"');
    expect(table).not.toContain('md-link-card');
    expect(prose).toContain('md-link-card');
  });

  it('renders fenced code without treating its contents as markdown', () => {
    const out = html('```ts\n- not a bullet\n```');
    expect(out).toContain('<pre');
    expect(out).toContain('- not a bullet');
    expect(out).not.toContain('<li');
  });

  it('covers inline bold, italic, strike, code and links', () => {
    const out = html('**b** *i* ~~s~~ `c` [text](https://nekkoagent.com)');
    expect(out).toContain('<strong>b</strong>');
    expect(out).toContain('<em>i</em>');
    expect(out).toContain('>s</s>');
    expect(out).toContain('>c</code>');
    expect(out).toContain('href="https://nekkoagent.com"');
  });

  it('auto-links a bare url', () => {
    expect(html('see https://nekkoagent.com now')).toContain('href="https://nekkoagent.com"');
  });

  it('never renders a link to a script-bearing scheme', () => {
    for (const href of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)']) {
      const out = html(`see ${href} and [click](${href})`);
      expect(out).not.toContain('<a ');
      expect(out).not.toContain('href=');
    }
  });

  it('passes only web schemes through the link-target guard', () => {
    expect(safeHref('https://nekkoagent.com')).toBe('https://nekkoagent.com');
    expect(safeHref('http://nekkoagent.com')).toBe('http://nekkoagent.com');
    expect(safeHref('mailto:hi@nekkoagent.com')).toBe('mailto:hi@nekkoagent.com');
    expect(safeHref('JavaScript:alert(1)')).toBeNull();
    expect(safeHref('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(safeHref('file:///etc/passwd')).toBeNull();
    expect(safeHref('/relative/path')).toBeNull();
    expect(safeHref('not a url')).toBeNull();
  });

  it('leaves snake_case and arithmetic alone', () => {
    const out = html('call some_long_name(x) when 2 * 3 * 4 is odd');
    expect(out).not.toContain('<em>');
    expect(out).toContain('some_long_name(x)');
  });

  it('renders nothing for empty text', () => {
    expect(html('')).not.toContain('<p');
    expect(html('   \n  ')).not.toContain('<p');
  });
});

const doc = (text: string) => renderToStaticMarkup(<Markdown text={text} doc />);

describe('Markdown (document mode)', () => {
  it('gives headings a real tag and a size scale', () => {
    expect(doc('# Title')).toContain('<h1');
    expect(doc('## Section')).toContain('<h2');
    expect(doc('###### Deep')).toContain('<h6');
    // Chat mode keeps its flat, quiet headings.
    expect(html('# Title')).not.toContain('<h1');
  });

  it('reflows a hard-wrapped paragraph instead of breaking every line', () => {
    const out = doc('one line\nwrapped here');
    expect(out).toContain('one line wrapped here');
    expect(out).not.toContain('<br/>');
  });

  it('strips embedded HTML down to its text, and drops layout-only lines', () => {
    const out = doc('<div align="center">\n\n# Nekko\n\n</div>');
    expect(out).not.toContain('&lt;div');
    expect(out).toContain('<h1');
    expect(out).toContain('Nekko');
  });

  it('does not rebuild a tag out of the text around a stripped one', () => {
    // One pass over `<<b>script>` strips `<b>` and leaves `<script>` behind.
    const out = doc('<<b>script>alert(1)</b>');
    expect(out).not.toContain('&lt;script');
    expect(out).toContain('alert(1)');
  });

  it('turns an HTML img into the same chip as markdown image syntax', () => {
    const out = doc('<img src="docs/shot.png" alt="A screenshot" />');
    expect(out).toContain('A screenshot');
    expect(out).not.toContain('<img');
  });

  it('hides HTML comments', () => {
    expect(doc('before\n\n<!-- hidden note -->\n\nafter')).not.toContain('hidden note');
  });

  it('renders task lists as checkboxes', () => {
    const out = doc('- [x] shipped\n- [ ] todo');
    expect(out).toContain('☑');
    expect(out).toContain('☐');
    expect(out).not.toContain('[x]');
  });

  it('leaves a relative link as plain text without a document folder', () => {
    const out = doc('see [the guide](CONTRIBUTING.md)');
    expect(out).toContain('the guide');
    expect(out).not.toContain('<a');
  });

  it('does not mistake indexed code for a link', () => {
    expect(html('read rows[0](x) carefully')).toContain('rows[0](x)');
  });
});

// The chat renderer splits text into blocks so a streaming reply re-parses only
// its tail. It has to produce exactly what parsing the whole string produces.
const whole = (text: string) =>
  renderToStaticMarkup(<div className="space-y-1 text-sm leading-[1.6]">{renderWhole(text, { doc: false })}</div>);

const FIXTURES = [
  'Nekko Agent project.\n- first thing\n- second thing',
  '- top\n  - child\n  - sibling\n- next top',
  'one\ntwo',
  '- bullet\n1. number',
  '1. first\n2. second',
  '1. first\n\n2. second\n\n3. third',
  '**Lead-in**\n\n1. **One.** a\n\n2. **Two.** b',
  '3. third\n4. fourth',
  '- a\n\n- b\n\n  - nested after a blank\n\n- c',
  '1. a\n\n- b',
  '## Heading',
  '> quoted',
  '---',
  '| Item | Count |\n| --- | --- |\n| Alpha | 1 |',
  '```ts\n- not a bullet\n```',
  '**b** *i* ~~s~~ `c` [text](https://nekkoagent.com)',
  'see https://nekkoagent.com now',
  'call some_long_name(x) when 2 * 3 * 4 is odd',
  '',
  '   \n  ',
  'read rows[0](x) carefully',
];

const REPLY = [
  '## Plan',
  '',
  'First I read the **parser** and the `tokenizer`, then:',
  '- split the lexer',
  '  - keep the fast path',
  '- add tests',
  '',
  '   ',
  '> A quote that runs',
  '> over two lines',
  '',
  '| File | Change |',
  '| --- | --- |',
  '| lexer.ts | split |',
  '',
  '```ts',
  'const x = 1;',
  '',
  '- still code',
  '```',
  'Text glued to the fence, then a rule:',
  '---',
  '1. one',
  '',
  '2. two',
  '',
  '  - nested after a blank',
  '',
  '3. three',
  '',
  '```',
  'an unlabelled fence',
  '```',
  '',
  'Done: see https://example.com/pr/1.',
].join('\n');

describe('Markdown block split', () => {
  it('renders every fixture exactly as the whole-text parse does', () => {
    for (const text of [...FIXTURES, REPLY]) expect(html(text)).toBe(whole(text));
  });

  it('matches the whole-text parse at every point of a streaming reply', () => {
    // Every prefix, which covers an unterminated fence, a half-typed table row,
    // a list mid-item and a line that is about to become blank.
    for (let n = 0; n <= REPLY.length; n++) {
      const prefix = REPLY.slice(0, n);
      expect(html(prefix), `prefix of ${n} chars`).toBe(whole(prefix));
    }
  });

  it('renders an unterminated fence as code while it streams', () => {
    const out = html('Here:\n\n```ts\nconst a = 1;\n- not yet a bullet');
    expect(out).toContain('<pre');
    expect(out).toContain('- not yet a bullet');
    expect(out).not.toContain('<li');
  });

  it('keeps a loose list under a topic label one list, as the whole-text parse does', () => {
    const text = '**Next steps:** 1. merge\n\n2. deploy';
    const chat = renderToStaticMarkup(<Markdown text={text} topics />);
    const wholeText = renderToStaticMarkup(
      <div className="space-y-1 text-sm leading-[1.6]">{renderWhole(text, { doc: false, topics: true, evidence: [] })}</div>,
    );
    expect(chat).toBe(wholeText);
    expect(chat.match(/<ol/g)).toHaveLength(1);
  });

  it('grows an earlier segment only by appending to it as a reply grows', () => {
    // A segment keeps its key, and its source only grows: a list absorbs the items
    // that follow its blank lines, so a streamed "2. " can extend an earlier list.
    const body = (s: ReturnType<typeof markdownSegments>[number]) => (s.kind === 'text' ? s.src : s.code);
    for (let n = 1; n < REPLY.length; n += 3) {
      const before = markdownSegments(REPLY.slice(0, n));
      const after = markdownSegments(REPLY.slice(0, n + 3));
      for (const seg of before.slice(0, -1)) {
        expect(after.some(s => s.key === seg.key && body(s).startsWith(body(seg)))).toBe(true);
      }
    }
  });
});

describe('code spans naming an output file', () => {
  it('draws a page, image or PDF named in code as a file chip', () => {
    const out = renderToStaticMarkup(<Markdown text={'Design: `reports/strip.html`.'} basePath="/repo" />);
    expect(out).toMatch(/<button[^>]*data-file-ref="\/repo\/reports\/strip\.html"[^>]*>/);
    expect(out).toContain('>strip.html<');
  });
  it('stays plain code when a relative path has no folder to resolve against', () => {
    const out = html('Design: `reports/strip.html`.');
    expect(out).not.toContain('<button');
    expect(out).toMatch(/<code[^>]*>reports\/strip\.html<\/code>/);
  });
});

describe('reply references as chips', () => {
  const refs = { repo: { owner: 'nekko-labs', repo: 'nekko-agent' }, files: ['/repo/apps/ios/App/RootView.swift', '/repo/apps/ios/App/Theme.swift'] };
  const reply = (text: string, sandbox = false) => renderToStaticMarkup(<MarkdownSandbox.Provider value={sandbox}><MarkdownRefs.Provider value={refs}><Markdown text={text} basePath="/repo" /></MarkdownRefs.Provider></MarkdownSandbox.Provider>);
  const sample = 'The cover is built with the same theme setup (RootView.swift:164-166). Since the Winter snow change (#2480), it draws snowfall (Theme.swift:165-167). Replaced in **PR #2640**.';

  it('turns file references and PR numbers in prose into chips', () => {
    const out = reply(sample);
    expect(out).toMatch(/data-file-ref="\/repo\/apps\/ios\/App\/RootView\.swift" title="\/repo\/apps\/ios\/App\/RootView\.swift, lines 164-166"/);
    expect(out).toContain('>:164-166<');
    expect(out).toContain('data-file-ref="/repo/apps/ios/App/Theme.swift"');
    expect(out).toContain('href="https://github.com/nekko-labs/nekko-agent/pull/2480"');
    expect(out).toContain('href="https://github.com/nekko-labs/nekko-agent/pull/2640"');
    expect(out).toContain('(<a');
  });
  it('chips a file or PR in code formatting and an issue by name', () => {
    const out = reply('See `src/App.tsx:12`, `#2480` and issue #12.');
    expect(out).toContain('data-file-ref="/repo/src/App.tsx" title="/repo/src/App.tsx, line 12"');
    expect(out).toContain('href="https://github.com/nekko-labs/nekko-agent/pull/2480"');
    expect(out).toContain('href="https://github.com/nekko-labs/nekko-agent/issues/12"');
    expect(out).toContain('data-issue-state');
  });
  it('leaves what it cannot place, or should not touch, as written', () => {
    const out = reply('Step #3, colour #2480ff, page.html#12, an untouched Other.swift:3, Node.js and\n```\nRootView.swift:1 #2480\n```');
    expect(out).not.toContain('data-file-ref');
    expect(out).not.toContain('github.com');
    expect(out).toContain('Step #3');
    expect(html('Since #2480 (RootView.swift:1)')).not.toMatch(/github\.com|data-file-ref/);
  });
  it('keeps file references as text in Sandbox', () => {
    expect(reply(sample, true)).not.toContain('data-file-ref');
  });
});

describe('fleet-setup card (#5225)', () => {
  const block = '```fleet-setup\n{"preference":"Balanced","computers":[{"id":"here","name":"This computer","takesWork":true,"model":"qwen3-8b","role":"Personal","largestTask":"Quick","why":"You use it"}]}\n```';
  const out = (text: string, sandbox = false) => renderToStaticMarkup(<MarkdownSandbox.Provider value={sandbox}><Markdown text={text} /></MarkdownSandbox.Provider>);

  it('shows an agent\'s setup block as a card to review and apply', () => {
    const html = out(`Here is what I recommend.\n\n${block}`);
    expect(html).toContain('data-fleet-setup-card');
    expect(html).toContain('Apply to Fleet');
    expect(html).toContain('This computer');
  });

  it('keeps a broken block, or one in Sandbox, as code', () => {
    expect(out('```fleet-setup\n{ not json\n```')).not.toContain('data-fleet-setup-card');
    expect(out(block, true)).not.toContain('data-fleet-setup-card');
  });
});

describe('sign-in commands with Hypergate', () => {
  const reply = (text: string) => renderToStaticMarkup(
    <ChatCodeRun.Provider value={{ sessionId: 's' }}><Markdown text={text} runnable /></ChatCodeRun.Provider>,
  );
  const login = '```powershell\ngh auth login --web\n```';

  it('offer a Hypergate sign-in instead of Run while Hypergate is running', () => {
    hypergate.info = { port: 7777 };
    try {
      const out = reply(login);
      expect(out).toContain('data-hypergate-login="github"');
      expect(out).toContain('Sign in through Hypergate');
      expect(out).not.toContain('data-run-command');
      expect(reply('```powershell\ngh pr list\n```')).toContain('data-run-command');
      // Hypergate runs the npm sign-in itself and holds the short session.
      expect(reply('```powershell\nnpm login --auth-type=web\n```')).toContain('data-hypergate-login="npm"');
      expect(reply('```bash\nfly auth login\n```')).toContain('Add to Hypergate');
    } finally {
      hypergate.info = null;
    }
  });

  it('keep Run when Hypergate is not on this computer', () => {
    const out = reply(login);
    expect(out).toContain('data-run-command');
    expect(out).not.toContain('data-hypergate-login');
  });
});

describe('code blocks', () => {
  it('caps the width of terminal commands and leaves other code full width', () => {
    expect(html('```powershell\nnpm whoami\n```')).toMatch(/data-shell="true" class="[^"]*max-w-3xl/);
    expect(html('```ts\nconst a = 1;\n```')).not.toContain('max-w-3xl');
  });

  const preClass = (lang: string) => html(`\`\`\`${lang}\nA long line.\n\`\`\``).match(/<pre[^>]*class="([^"]*)"/)?.[1];

  it.each(['', 'text', 'TXT', 'plain', 'plaintext'])('wraps a plain text block (%j)', (lang) => {
    expect(preClass(lang)).toContain('whitespace-pre-wrap wrap-anywhere');
    expect(preClass(lang)).not.toContain('overflow-x-auto');
  });

  it.each(['ts', 'bash', 'json', 'diff'])('keeps the lines of real code and scrolls them sideways (%s)', (lang) => {
    expect(preClass(lang)).toContain('overflow-x-auto');
    expect(preClass(lang)).not.toContain('whitespace-pre-wrap');
  });
});
