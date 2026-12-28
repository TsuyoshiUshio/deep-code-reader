const paths = {
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  panel: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm5 0v16',
  back: 'm14 6-6 6 6 6', forward: 'm10 6 6 6-6 6', down: 'm6 9 6 6 6-6',
  pin: 'M9 4h6l-1 5 4 4v2H6v-2l4-4-1-5Zm3 11v6',
  search: 'M15 15l5 5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  code: 'm8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18',
  graph: 'M6 8v8m3 2h6m0-12H9m7 2-8 8M3 4h6v4H3Zm12 0h6v4h-6ZM3 16h6v4H3Zm12 0h6v4h-6Z',
  copy: 'M8 8h12v12H8ZM4 16V4h12', send: 'm3 4 18 8-18 8 3-8-3-8Zm3 8h15',
  minimize: 'M6 12h12', close: 'm6 6 12 12M18 6 6 18', expand: 'm6 15 6-6 6 6',
  file: 'M6 3h8l4 4v14H6Zm8 0v5h4M9 13h6m-6 4h6',
  preview: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Zm13 0a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z',
  lines: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  comment: 'M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9l-5 4v-4h0a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z',
  check: 'm5 12 4 4L19 6',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20m-10-10a16 16 0 0 1 0 20m0-20a16 16 0 0 0 0 20',
};

export const svgNS = 'http://www.w3.org/2000/svg';

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children) {
    if (typeof child === 'string') node.append(document.createTextNode(child));
    else if (child) node.append(child);
  }
  return node;
}

export function svg(tag, attrs = {}) {
  const node = document.createElementNS(svgNS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

export function icon(name) {
  const node = svg('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.65, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
  node.append(svg('path', { d: paths[name] }));
  return node;
}

export function button(label, glyph, click, { className = '', iconOnly = false, ...attrs } = {}) {
  const node = el('button', { type: 'button', class: className, ...attrs,
    'aria-label': iconOnly ? label : attrs['aria-label'], title: iconOnly ? label : attrs.title }, glyph && icon(glyph), !iconOnly && label);
  node.addEventListener('click', click);
  return node;
}

export function setLabel(node, label) {
  node.setAttribute('aria-label', label);
  node.title = label;
}

export const basename = path => path.split('/').at(-1);

export function emptyView(title, body, { glyph = 'file', brand = false, actions = [] } = {}) {
  const mark = brand ? el('img', { src: './logo.svg', alt: '' }) : icon(glyph);
  return el('div', { class: 'empty-wrap' }, el('div', { class: 'empty' },
    el('div', { class: `empty-mark${brand ? ' branded' : ''}` }, mark),
    el('h1', {}, title), body && el('p', {}, body), ...actions));
}
