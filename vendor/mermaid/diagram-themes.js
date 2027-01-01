// Nekko's local renderer, separate from the pinned Mermaid library. Loaded by the
// desktop bundle and the two offline phone renderers, never by a displayed SVG.
// Emit only static SVG/CSS. Never copy a source label or class into a style rule.
globalThis.nekkoDiagramTheme = function (svg, theme, dark, accent, surface) {
  const end = svg.lastIndexOf('</svg>');
  if (end < 0) return svg;
  const color = (value, fallback) => /^#(?:[a-f0-9]{3}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value) ? value : fallback;
  const base = color(surface, dark ? '#373044' : '#eae2ef');
  const ink = dark ? '#faf6ff' : '#261d2b';
  const flat = theme === 'Flat', fun = theme === 'Fun', colorful = theme === 'Colorful';
  const wire = flat ? (dark ? '#beb6ca' : '#685e70') : fun ? (dark ? '#ffac89' : '#b44470')
    : colorful ? (dark ? '#a9bdff' : '#5068bc') : color(accent, dark ? '#e8b4d3' : '#803c69');
  const gradients = [];
  function gradient(name, from, to, middle) {
    const id = 'nekko-' + name;
    gradients.push(`<linearGradient id="${id}" x2="100%" y2="65%"><stop stop-color="${from}"/>${middle ? '<stop offset="52%" stop-color="' + middle + '"/>' : ''}<stop offset="100%" stop-color="${to}"/></linearGradient>`);
    return 'url(#' + id + ')';
  }
  let fill = base, edge = 'none', text = ink, roles = '';
  const role = (selector, paint, label) => `${selector}{--block:${paint};--label:${label}}`;
  if (fun) {
    fill = gradient('plum', '#190019', '#3a1438');
    edge = gradient('sunset', '#ff7eb6', '#ffd36b', '#ff9f6e');
    text = '#fff';
    roles = role('.node.engine, .node.processing', edge, '#270f23');
  } else if (colorful) {
    fill = gradient('blue', '#dee6ff', '#a9bdff');
    text = '#16223a';
    roles = [
      role('.node:nth-child(3n+2), .node.service', gradient('mint', '#c2f4e8', '#73dbc4'), text),
      role('.node:nth-child(3n), .node.storage', gradient('peach', '#ffe2c1', '#ffbc80'), text),
      role('.node.interface', fill, text),
      role('.node.service', 'url(#nekko-mint)', text),
      role('.node.engine, .node.processing', gradient('orchid', '#fac9ec', '#e090da'), text),
      role('.node.external', gradient('lilac', '#e8dcff', '#bba1ff'), text),
    ].join('');
  } else if (!flat) {
    fill = gradient('smart', dark ? '#514557' : '#fff', base);
    roles = role('.node.engine, .node.processing', gradient('core', '#98547e', '#583963'), '#fff');
  }
  // Mermaid scopes its CSS to the generated SVG id. Match its specificity without
  // !important so authored inline fills, link colors and label styles take priority.
  const root = 'svg:is(#nekko, [id])';
  const shadow = flat ? 'none' : fun ? 'drop-shadow(0 3px 0 #82375c)' : 'drop-shadow(0 3px 3px #09061038)';
  const css = `
    svg { --block:${fill}; --label:${text}; --arrow:${wire}; }
    ${roles}
    ${root} :is(.node, .actor) { color:var(--label) }
    ${root} :is(.node, .actor) :is(rect, circle, ellipse, polygon, path.label-container),
    ${root} rect.actor, ${root} rect.actor-top, ${root} rect.actor-bottom {
      fill:var(--block); stroke:${edge}; stroke-width:2px; filter:${shadow};
    }
    ${root} .node rect.basic.label-container:not([rx]), ${root} rect.actor {
      rx:${fun ? 24 : flat ? 6 : 12}px;
    }
    ${root} .node:not(:has([style*="fill:"])) :is(.nodeLabel, .nodeLabel p, text, tspan),
    ${root} text.actor, ${root} text.actor tspan { fill:var(--label); color:var(--label); }
    ${root} :is(.flowchart-link,.messageLine0,.messageLine1,.transition) { stroke:var(--arrow);stroke-linejoin:round; }
    ${root} .flowchart-link.edge-thickness-normal { stroke-width:${flat ? 1.5 : 2}px; }
    ${root} marker.marker { fill:var(--arrow);stroke:var(--arrow); }
  `;
  return svg.slice(0, end) + '<defs>' + gradients.join('') + '</defs><style>' + css + '</style>' + svg.slice(end);
};
