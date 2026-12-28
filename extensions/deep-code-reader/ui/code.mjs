import { el, setLabel } from './dom.mjs';

const rowHeight = 24;
const chunkSize = 160;
const rowNumber = row => Number(row.dataset.line);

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

export function createCode({ get, toolbar, restoreAsk, select }) {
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
  let frame = 0;

  function placeToolbar() {
    frame = 0;
    if (toolbar.hidden) return;
    const { selection } = get();
    const padding = 8;
    const viewport = root.clientHeight;
    const height = Math.min(toolbar.scrollHeight + 2, viewport - padding * 2);
    const bottom = Math.max(padding, viewport - height - padding);
    const first = body.offsetTop + (selection.start - 1) * rowHeight - scroll.scrollTop;
    const after = body.offsetTop + selection.end * rowHeight - scroll.scrollTop;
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
    const target = body.offsetTop + (line - 1) * rowHeight;
    if (target < scroll.scrollTop + 12 || target + rowHeight > scroll.scrollTop + scroll.clientHeight - 20) {
      scroll.scrollTop = target - Math.min(100, scroll.clientHeight / 4);
    }
    if (flash && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      row.animate([{ boxShadow: 'inset 0 0 0 1px var(--lantern)' }, { boxShadow: 'inset 0 0 0 1px transparent' }],
        { duration: 820 });
    }
    schedule();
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
    const chunks = [];
    lines = [];
    gutters = [];
    painted = null;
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
        for (const [style, text] of file.lines[j]) {
          for (const char of text) width += char === '\t' ? 4 - width % 4 : char.codePointAt(0) > 0x2fff ? 2 : 1;
          if (style === 0 && !file.highlighted) source.append(document.createTextNode(text));
          else source.append(el('span', { class: `tok-${style}` }, text));
        }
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
    gutters.forEach((gutter, i) => {
      const { mark, removed } = lines[i].dataset;
      const boundaries = removed ? removed.split(' ').map(key => t.scope.removed[key]) : [];
      setLabel(gutter, [t.line(i + 1), t.scope.status[mark], ...boundaries].filter(Boolean).join(' · '));
    });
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
    const y = event.clientY - body.getBoundingClientRect().top;
    const n = Math.max(1, Math.min(lines.length, Math.floor(y / rowHeight) + 1));
    choose(gesture.anchor, n);
  });
  document.addEventListener('pointerup', event => {
    if (gesture?.pointer !== event.pointerId) return;
    const kind = gesture.kind;
    gesture = null;
    if (kind !== 'native') return;
    const range = nativeLineRange(body);
    if (range) select(range, range.start);
  });
  document.addEventListener('pointercancel', event => {
    if (gesture?.pointer === event.pointerId) gesture = null;
  });
  body.addEventListener('click', event => {
    const gutter = event.target.closest('[data-gutter]');
    if (!gutter || event.detail !== 0) return;
    window.getSelection()?.removeAllRanges();
    const n = Number(gutter.dataset.gutter);
    choose(event.shiftKey ? get().anchor ?? n : n, n);
  });
  body.addEventListener('keydown', event => {
    const gutter = event.target.closest('[data-gutter]');
    if (!gutter || event.altKey || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const line = Number(gutter.dataset.gutter);
    const next = Math.max(1, Math.min(lines.length, line + (event.key === 'ArrowDown' ? 1 : -1)));
    jump(next);
    focusLine(next);
    if (event.shiftKey) choose(get().anchor ?? line, next);
  });
  return { root, scroll, mount, translate, paint, jump, focusLine, schedule };
}
