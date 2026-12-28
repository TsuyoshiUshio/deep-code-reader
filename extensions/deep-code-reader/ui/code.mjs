import { el, setLabel } from './dom.mjs';

const rowHeight = 24;
const chunkSize = 160;
const rowNumber = row => Number(row.dataset.line);

function lowerBound(items, test) {
  let first = 0, last = items.length;
  while (first < last) {
    const mid = Math.floor((first + last) / 2);
    if (test(items[mid])) last = mid;
    else first = mid + 1;
  }
  return first;
}

function sourcePosition(root, node, offset) {
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  const line = element.closest('.source-line');
  if (!line || !root.contains(line)) return null;
  const prefix = document.createRange();
  prefix.selectNodeContents(line);
  prefix.setEnd(node, offset);
  return { line: rowNumber(line.parentElement), column: prefix.toString().length };
}

export function nativeLineRange(root, selection = window.getSelection()) {
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const start = sourcePosition(root, range.startContainer, range.startOffset);
  const end = sourcePosition(root, range.endContainer, range.endOffset);
  if (!start || !end) return null;
  return { start: start.line, end: Math.max(start.line, end.line - Number(end.column === 0)) };
}

export function readSource(file, { start, end }) {
  return file.lines.slice(start - 1, end).map(line => line.map(([, text]) => text).join('')).join('\n');
}

export async function writeClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    const active = document.activeElement;
    const selection = window.getSelection();
    const ranges = Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange());
    const field = el('textarea', { class: 'clipboard-buffer', tabindex: '-1', readonly: true });
    field.value = text;
    document.body.append(field);
    try {
      field.select();
      if (!document.execCommand('copy')) throw new Error('Copy failed');
    } finally {
      field.remove();
      active?.focus({ preventScroll: true });
      if (ranges.length) {
        selection.removeAllRanges();
        ranges.forEach(range => selection.addRange(range));
      }
    }
  }
}

function styleRules(table) {
  const sheet = new CSSStyleSheet();
  const sample = document.createElement('span').style;
  function color(value) {
    sample.color = '';
    sample.color = value;
    return sample.color || 'inherit';
  }
  sheet.replaceSync(table.map(({ light, dark, italic, bold }, i) =>
    `.tok-${i}{color:light-dark(${color(light)},${color(dark)});${italic ? 'font-style:italic;' : ''}${bold ? 'font-weight:700;' : ''}}`).join('\n'));
  return sheet;
}

function sourceNodes(tokens, highlighted, links = []) {
  const nodes = [];
  let column = 0;
  let next = 0;
  let anchor = null;
  for (const [style, text] of tokens) {
    for (let offset = 0; offset < text.length;) {
      const link = links[next];
      const inside = link && column >= link.start;
      const length = Math.min(text.length - offset, link ? (inside ? link.end : link.start) - column : Infinity);
      const piece = text.slice(offset, offset + length);
      const node = style === 0 && !highlighted ? document.createTextNode(piece) : el('span', { class: `tok-${style}` }, piece);
      if (inside) {
        if (!anchor) nodes.push(anchor = el('span', { class: 'definition-link', role: 'link', tabindex: '-1' }));
        anchor.append(node);
      } else nodes.push(node);
      offset += length;
      column += length;
      if (inside && column === link.end) {
        next++;
        anchor = null;
      }
    }
  }
  return nodes;
}

export function createCode({ get, toolbar, restoreAsk, select, follow }) {
  const scroll = el('div', { class: 'code-scroll', tabindex: '0', role: 'region', id: 'source-code' });
  const root = el('div', { class: 'code-stage' }, scroll, toolbar, restoreAsk);
  const body = el('div', { class: 'source' });
  scroll.append(body);
  let lines = [];
  let gutters = [];
  let sheet;
  let painted = null;
  let keyboardLine = 1;
  let gesture = null;
  let mounted = null;
  let anchors = new Map();
  let pendingLinks = null;
  let landed = null;
  let frame = 0;
  let decorations = new Map();
  let lanes = [];
  let chunks = [];

  function placeToolbar() {
    frame = 0;
    if (toolbar.hidden) return;
    const { selection } = get();
    const padding = 8;
    const viewport = root.clientHeight;
    const height = Math.min(toolbar.scrollHeight + 2, viewport - padding * 2);
    const bottom = Math.max(padding, viewport - height - padding);
    const origin = scroll.getBoundingClientRect().top;
    const first = lines[selection.start - 1].getBoundingClientRect().top - origin;
    const after = lines[selection.end - 1].getBoundingClientRect().bottom - origin;
    let top;
    let maxHeight = viewport - padding * 2;
    if (first < 0 && after <= 0) top = padding;
    else if (first >= viewport) top = bottom;
    else if (after + padding <= bottom) top = Math.max(padding, after + padding);
    else if (first >= height + padding * 2) top = Math.min(bottom, first - height - padding);
    else if (first < 0 || bottom >= first + rowHeight) top = bottom;
    else if (first >= viewport - first - rowHeight) {
      top = padding;
      maxHeight = Math.max(0, first - padding * 2);
    } else {
      top = first + rowHeight + padding;
      maxHeight = Math.max(0, viewport - top - padding);
    }
    const laneBefore = lanes[lowerBound(lanes, line => line >= selection.start) - 1];
    const laneAfter = lanes[lowerBound(lanes, line => line >= selection.end)];
    const above = decorations.get(laneBefore)?.panel.getBoundingClientRect();
    const below = decorations.get(laneAfter)?.panel.getBoundingClientRect();
    const intersects = box => box && top < box.bottom - origin && top + Math.min(height, maxHeight) > box.top - origin;
    if (intersects(above) || intersects(below)) {
      const gap = (start, end) => ({ start: Math.max(padding, start), end: Math.min(viewport - padding, end) });
      const gaps = [
        gap(after + padding, below ? below.top - origin - padding : viewport),
        gap(above ? above.bottom - origin + padding : 0, first - padding),
        ...(above ? [gap(0, above.top - origin - padding / 2)] : []),
        ...(below ? [gap(below.bottom - origin + padding / 2, viewport)] : []),
      ];
      const space = ({ start, end }) => end - start;
      const best = gaps.find(item => space(item) >= height) ?? gaps.sort((a, b) => space(b) - space(a))[0];
      if (space(best) >= Math.min(64, height)) {
        maxHeight = space(best);
        top = Math.max(best.start, Math.min(top, best.end - height));
      }
    }
    toolbar.style.top = `${top}px`;
    toolbar.style.maxHeight = `${maxHeight}px`;
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(placeToolbar);
  }
  scroll.addEventListener('scroll', schedule, { passive: true });
  const resize = new ResizeObserver(schedule);
  resize.observe(root);
  resize.observe(toolbar);

  function focusLine(n) {
    if (!gutters[n - 1]) return;
    if (gutters[keyboardLine - 1]) gutters[keyboardLine - 1].tabIndex = -1;
    keyboardLine = n;
    gutters[n - 1].tabIndex = 0;
    gutters[n - 1].focus({ preventScroll: true });
  }

  function jump(line, flash = false) {
    const row = lines[line - 1];
    if (!row) return;
    const origin = scroll.getBoundingClientRect().top;
    const rect = row.getBoundingClientRect();
    const target = rect.top - origin;
    if (target < 12 || rect.bottom - origin > scroll.clientHeight - 20) {
      scroll.scrollTop += target - Math.min(100, scroll.clientHeight / 4);
    }
    if (flash && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      row.animate([{ boxShadow: 'inset 0 0 0 1px var(--lantern)' }, { boxShadow: 'inset 0 0 0 1px transparent' }],
        { duration: 820 });
    }
    schedule();
  }

  function land(line, flash) {
    line = Math.min(line, lines.length);
    landed?.classList.remove('landed');
    landed = lines[line - 1];
    landed?.classList.add('landed');
    jump(line, flash);
    focusLine(line);
  }

  function link(links) {
    if (gesture) {
      pendingLinks = links;
      return;
    }
    pendingLinks = null;
    const byLine = Map.groupBy(links, ({ line }) => line);
    anchors = new Map();
    for (const [line, items] of byLine) {
      const source = lines[line - 1]?.querySelector('.source-line');
      if (!source) continue;
      source.replaceChildren(...sourceNodes(mounted.lines[line - 1], mounted.highlighted, items));
      source.querySelectorAll('.definition-link').forEach((anchor, i) => {
        anchor.dataset.certainty = items[i].certainty;
        anchors.set(anchor, items[i]);
      });
    }
    labelLinks();
  }

  function labelLinks() {
    const { t } = get();
    for (const [anchor, { target, certainty }] of anchors) {
      anchor.title = [t.definition(target.path, target.line), certainty === 'name-match' && t.nameMatch].filter(Boolean).join(' · ');
    }
  }

  function paint() {
    const { selection } = get();
    function toggle(n, on) {
      lines[n - 1]?.classList.toggle('selected', on);
      gutters[n - 1]?.setAttribute('aria-pressed', String(on));
    }
    if (painted) {
      for (let n = painted.start; n <= painted.end; n++) {
        if (!selection || n < selection.start || n > selection.end) toggle(n, false);
      }
    }
    if (selection) {
      for (let n = selection.start; n <= selection.end; n++) {
        if (!painted || n < painted.start || n > painted.end) toggle(n, true);
      }
    }
    painted = selection;
    schedule();
  }

  function mount(file) {
    const sheets = document.adoptedStyleSheets.filter(candidate => candidate !== sheet);
    sheet = styleRules(file.styles);
    document.adoptedStyleSheets = [...sheets, sheet];
    let columns = 0;
    chunks = [];
    decorations = new Map();
    lanes = [];
    body.classList.remove('has-comments');
    lines = [];
    gutters = [];
    painted = null;
    mounted = file;
    anchors = new Map();
    pendingLinks = null;
    landed = null;
    keyboardLine = 1;
    const marks = new Map(), removals = new Map();
    for (const { kind, start, end } of file.marks ?? []) {
      if (kind === 'removed') {
        const line = Math.max(1, start);
        removals.set(line, [...removals.get(line) ?? [], start === 0 ? 'before' : 'after']);
      } else for (let n = start; n <= end; n++) marks.set(n, kind);
    }
    for (let i = 0; i < file.lines.length; i += chunkSize) {
      const chunk = el('div', { class: 'code-chunk' });
      const end = Math.min(i + chunkSize, file.lines.length);
      chunk.style.setProperty('--chunk-height', `${(end - i) * rowHeight}px`);
      for (let j = i; j < end; j++) {
        const n = j + 1;
        const gutter = el('button', { class: 'gutter', type: 'button', tabindex: n === 1 ? '0' : '-1',
          'aria-pressed': 'false', 'data-gutter': n }, String(n));
        const source = el('span', { class: 'source-line' });
        let width = 0;
        for (const [, text] of file.lines[j]) {
          for (const char of text) width += char === '\t' ? 4 - width % 4 : char.codePointAt(0) > 0x2fff ? 2 : 1;
        }
        source.append(...sourceNodes(file.lines[j], file.highlighted));
        if (!width) source.append(el('br'));
        columns = Math.max(columns, width);
        const row = el('div', { class: 'code-row', 'data-line': n,
          'data-mark': marks.get(n) ?? null, 'data-removed': removals.get(n)?.join(' ') ?? null }, gutter, source);
        chunk.append(row);
        lines.push(row);
        gutters.push(gutter);
      }
      chunks.push(chunk);
    }
    body.style.setProperty('--columns', columns);
    root.style.setProperty('--digits', Math.max(2, String(lines.length).length));
    body.replaceChildren(...chunks);
    translate();
    scroll.scrollTop = 0;
    scroll.scrollLeft = 0;
    paint();
  }

  function translate() {
    const { t } = get();
    scroll.setAttribute('aria-label', t.source);
    labelLinks();
    gutters.forEach((gutter, i) => {
      const { mark, removed } = lines[i].dataset;
      const boundaries = removed ? removed.split(' ').map(key => t.scope.removed[key]) : [];
      setLabel(gutter, [t.line(i + 1), t.scope.status[mark], ...boundaries].filter(Boolean).join(' · '));
    });
  }

  function decorate(next, anchor) {
    const row = lines[anchor - 1];
    const top = row?.getBoundingClientRect().top;
    const touched = new Set();
    for (const [line, { marker, panel }] of decorations) {
      marker.remove();
      panel?.remove();
      touched.add(Math.floor((line - 1) / chunkSize));
    }
    for (const [line, { marker, panel }] of next) {
      const row = lines[line - 1];
      if (!row) continue;
      row.firstChild.after(marker);
      if (panel) row.after(panel);
      touched.add(Math.floor((line - 1) / chunkSize));
    }
    decorations = next;
    lanes = [...next].filter(([, { panel }]) => panel).map(([line]) => line).sort((a, b) => a - b);
    body.classList.toggle('has-comments', next.size > 0);
    for (const i of touched) chunks[i]?.classList.toggle('expanded-chunk', Boolean(chunks[i].querySelector('.comment-lane')));
    if (row && row.isConnected) scroll.scrollTop += row.getBoundingClientRect().top - top;
    schedule();
  }

  function rowAt(y) {
    function lastBefore(nodes, lo, hi) {
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (nodes[mid].getBoundingClientRect().top <= y) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    }
    const first = lastBefore(chunks, 0, chunks.length - 1) * chunkSize;
    return 1 + lastBefore(lines, first, Math.min(first + chunkSize, lines.length) - 1);
  }

  function choose(start, end) {
    select({ start: Math.min(start, end), end: Math.max(start, end) }, start);
  }
  body.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    const gutter = event.target.closest('[data-gutter]');
    if (!gutter) {
      if (event.target.closest('.source-line')) gesture = { kind: 'native', pointer: event.pointerId };
      return;
    }
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    const n = Number(gutter.dataset.gutter);
    const anchor = event.shiftKey ? get().anchor ?? n : n;
    gesture = { kind: 'gutter', anchor, pointer: event.pointerId };
    body.setPointerCapture(event.pointerId);
    focusLine(n);
    choose(anchor, n);
  });
  body.addEventListener('pointermove', event => {
    if (gesture?.kind !== 'gutter' || gesture.pointer !== event.pointerId) return;
    choose(gesture.anchor, rowAt(event.clientY));
  });
  document.addEventListener('pointerup', event => {
    if (gesture?.pointer !== event.pointerId) return;
    const kind = gesture.kind;
    gesture = null;
    if (kind === 'native') {
      const range = nativeLineRange(body);
      if (range) select(range, range.start);
    }
    if (pendingLinks) link(pendingLinks);
  });
  document.addEventListener('pointercancel', event => {
    if (gesture?.pointer !== event.pointerId) return;
    gesture = null;
    if (pendingLinks) link(pendingLinks);
  });
  body.addEventListener('click', event => {
    const target = anchors.get(event.target.closest('.definition-link'));
    if (target) {
      if (window.getSelection().isCollapsed) follow(target);
      return;
    }
    const gutter = event.target.closest('[data-gutter]');
    if (!gutter || event.detail !== 0) return;
    window.getSelection()?.removeAllRanges();
    const n = Number(gutter.dataset.gutter);
    choose(event.shiftKey ? get().anchor ?? n : n, n);
  });
  body.addEventListener('keydown', event => {
    if (event.altKey) return;
    const target = anchors.get(event.target);
    if (target && event.key === 'Enter') {
      event.preventDefault();
      follow(target);
      return;
    }
    if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      const row = event.target.closest('.code-row');
      if (!row) return;
      const stops = [...row.querySelectorAll('.gutter, .comment-marker, .definition-link')];
      const stop = stops[stops.indexOf(event.target) + (event.key === 'ArrowRight' ? 1 : -1)];
      if (!stop) return;
      event.preventDefault();
      stop.focus();
      return;
    }
    const gutter = event.target.closest('[data-gutter]');
    if (!gutter || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const line = Number(gutter.dataset.gutter);
    const next = Math.max(1, Math.min(lines.length, line + (event.key === 'ArrowDown' ? 1 : -1)));
    jump(next);
    focusLine(next);
    if (event.shiftKey) choose(get().anchor ?? line, next);
  });
  document.addEventListener('copy', event => {
    const selection = window.getSelection();
    if (!decorations.size || !event.clipboardData || !selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    const start = sourcePosition(body, range.startContainer, range.startOffset);
    const end = sourcePosition(body, range.endContainer, range.endOffset);
    if (!start || !end || start.line === end.line) return;
    const text = mounted.lines.slice(start.line - 1, end.line).map(line => line.map(([, piece]) => piece).join(''));
    text[text.length - 1] = text.at(-1).slice(0, end.column);
    text[0] = text[0].slice(start.column);
    event.clipboardData.setData('text/plain', text.join('\n'));
    event.preventDefault();
  });
  return { root, scroll, mount, translate, paint, link, land, jump, focusLine, schedule, decorate };
}
