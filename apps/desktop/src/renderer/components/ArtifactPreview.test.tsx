import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.hoisted(function () { Object.assign(globalThis, { window: {}, localStorage: { getItem: function () { return null; } } }); });
import { ArtifactPreview, diagramDocument, diagramSize, isolatedDocument, MermaidDiagram, SERVED_PREVIEW_SANDBOX, ZoomFrame } from './ArtifactPreview.js';
import { Markdown } from './Markdown.js';

describe('artifact previews', () => {
  it('puts network and app isolation policy before untrusted content', () => {
    const html = isolatedDocument('<script>fetch("https://example.com")</script>');
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<script>'));
    for (const policy of ["default-src 'none'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'"]) expect(html).toContain(policy);
    expect(html).not.toContain('allow-same-origin');
  });
  it('starts with scripts disabled and exposes responsive viewport controls', () => {
    const html = renderToStaticMarkup(<ArtifactPreview source="<h1>Design</h1>" />);
    expect(html).toContain('sandbox=""');
    expect(html).toContain('Open interactive preview');
    expect(html).toContain('375px');
    expect(html).toContain('1280px');
  });
  it('serves a page with its folder when the host can, with the internet off', () => {
    const win = globalThis.window as unknown as { nekko?: unknown };
    win.nekko = { serveHtmlPreview: vi.fn(), releaseHtmlPreview: vi.fn() };
    try {
      const html = renderToStaticMarkup(<ArtifactPreview source="<h1>Design</h1>" path="/d/site/index.html" />);
      expect(html).toContain('data-served-preview');
      expect(html).toMatch(/aria-pressed="false"[^>]*data-preview-internet/);
      expect(html).toContain('Load from internet');
      expect(html).not.toContain('Open interactive preview');
      // An SVG, or a host with nothing to serve it, keeps the scriptless frame.
      expect(renderToStaticMarkup(<ArtifactPreview source="<svg/>" path="/d/site/logo.svg" />)).toContain('sandbox=""');
      win.nekko = {};
      expect(renderToStaticMarkup(<ArtifactPreview source="<h1>Design</h1>" path="/d/site/index.html" />)).toContain('sandbox=""');
    } finally {
      delete win.nekko;
    }
  });
  it('gives a served page scripts but never the app origin, popups or top navigation', () => {
    expect(SERVED_PREVIEW_SANDBOX.split(' ')).toContain('allow-scripts');
    for (const token of ['allow-same-origin', 'allow-popups', 'allow-top-navigation']) expect(SERVED_PREVIEW_SANDBOX).not.toContain(token);
  });
  it('sizes diagrams from the root viewBox and caps tall charts to the viewport', () => {
    expect(diagramSize('<svg viewBox="-8 -8 800 720"/>')).toEqual({ aspectRatio: '800 / 720', maxWidth: 800, maxHeight: 'max(320px, 75vh)' });
    expect(diagramSize('<svg viewBox="0 0 0 100"/>')).toEqual({ height: 320 });
    expect(diagramSize('<svg><svg viewBox="0 0 100 100"/></svg>')).toEqual({ height: 320 });
  });
  it('keeps diagram source available before async rendering', () => {
    expect(renderToStaticMarkup(<MermaidDiagram code="graph TD; A-->B" />)).toContain('Mermaid source');
    expect(renderToStaticMarkup(<Markdown text={'```mermaid\ngraph TD; A-->B\n```'} />)).toContain('Rendering diagram');
  });
  it('keeps every diagram frame scriptless and zooms the frame from outside', () => {
    const doc = diagramDocument('<svg/>');
    expect(doc).not.toContain('<script');
    expect(doc).toContain("connect-src 'none'");
    expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(doc.indexOf('<svg'));
    const frame = renderToStaticMarkup(<ZoomFrame srcDoc={doc} title="t" />);
    expect(frame).toContain('sandbox=""');
    expect(frame).toContain('pointer-events:none');
    expect(frame).toContain('scale(1)');
    // The full-window overlay is not mounted until the user asks for it.
    expect(renderToStaticMarkup(<MermaidDiagram code="graph TD; A-->B" />)).not.toContain('data-mermaid-fullscreen');
  });
  it('keeps inline diagrams transparent and preserves the hover target', () => {
    const doc = diagramDocument('<svg/>');
    expect(doc).toContain('body{background:transparent}');
    expect(doc).not.toContain('radial-gradient');
    const html = renderToStaticMarkup(<MermaidDiagram code="graph TD; A-->B" />);
    expect(html).toContain('group/diagram');
    expect(html).not.toMatch(/diagram-canvas|diagram-card/);
    expect(html).toContain('Mermaid source');
  });
  it('defaults to Smart, supports each style in both views and respects authored overrides', () => {
    const svg = '<svg id="example"><rect style="fill:red"/></svg>';
    for (const canvas of [true, false]) {
      const smart = diagramDocument(svg, undefined, canvas);
      expect(smart).toBe(diagramDocument(svg, undefined, canvas, 'Smart'));
      expect(smart).toContain('nekko-smart');
      expect(smart).toContain('rect.basic.label-container:not([rx])');
      expect(smart).toContain('.flowchart-link.edge-thickness-normal');
      expect(smart).toContain('marker.marker');
      expect(smart).toContain('fill:red');
      expect(smart).not.toMatch(/(?:fill|stroke):[^;}]*!important/);
      expect(diagramDocument(svg, undefined, canvas, 'Fun')).toContain('nekko-sunset');
      expect(diagramDocument(svg, undefined, canvas, 'Colorful')).toContain('nekko-mint');
      const flat = diagramDocument(svg, undefined, canvas, 'Flat');
      expect(flat).not.toContain('linearGradient');
      expect(flat).not.toContain('drop-shadow');
    }
    const theme = { accent: '#b47ca2', secondary: '#202027', line: '#888', foreground: '#fff', background: '#222', dark: true };
    const unsafe = diagramDocument(svg, { ...theme, accent: '</style><script>', secondary: 'url(bad)' });
    expect(unsafe).toBe(diagramDocument(svg, { ...theme, accent: '#e8b4d3', secondary: '#373044' }));
  });
  it('keeps the dotted canvas in file previews and the full window', () => {
    const doc = diagramDocument('<svg/>', undefined, true);
    expect(doc).toContain('background-color:');
    expect(doc).toContain('radial-gradient');
    const html = renderToStaticMarkup(<MermaidDiagram code="graph TD; A-->B" canvas />);
    expect(html).toContain('diagram-canvas diagram-card');
    const zoom = renderToStaticMarkup(<ZoomFrame srcDoc={doc} title="t" />);
    expect(zoom).toContain('diagram-canvas');
    expect(zoom).not.toContain('bg-white');
  });
  it('does not read or fetch an image during message rendering', () => {
    const html = renderToStaticMarkup(<Markdown text="![Evidence](/project/shot.png)" />);
    expect(html).toContain('Loading image…');
    expect(html).toContain('Open source');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('src=');
  });
  it('recognizes generated artifact links in relative folders and Windows paths', () => {
    expect(renderToStaticMarkup(<Markdown text="[Download the editable SVG](nekko-designs/autumn-spooky-cat.svg)" basePath="/project" />)).toContain('Open /project/nekko-designs/autumn-spooky-cat.svg');
    expect(renderToStaticMarkup(<Markdown text="[Art](C:/project/cat.svg)" />)).toContain('Open C:/project/cat.svg');
    expect(renderToStaticMarkup(<Markdown text="arr[0](x)" />)).not.toContain('<button');
  });
  it('opens local artifacts but rejects executable and network-share targets', () => {
    expect(renderToStaticMarkup(<Markdown text="[Report](/project/report.md)" />)).toContain('Open /project/report.md');
    for (const path of ['javascript:alert', 'data:text/html,hello', '//server/share']) {
      expect(renderToStaticMarkup(<Markdown text={`[bad](${path})`} basePath="/project" />)).not.toContain('<button');
    }
  });
});
