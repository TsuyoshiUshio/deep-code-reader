import { basename, button, el, icon, svg } from './dom.mjs';

export function createGraph(graph, t, jump, selection, position) {
  const root = el('section', { class: 'graph-stage' });
  const laneNav = el('div', { class: 'graph-lanes', hidden: true });
  const legend = el('div', { class: 'graph-legend' },
    el('span', {}, el('i', { class: 'key-line' }), t.resolved),
    el('span', {}, el('i', { class: 'key-line approximate' }), t.nameMatch), laneNav);
  const wires = svg('svg', { class: 'wires', 'aria-hidden': 'true' });
  const badges = el('div', { class: 'call-badges' });
  const diagram = el('div', { class: 'diagram' }, wires, badges);
  const scroller = el('div', { class: 'graph-scroll', tabindex: '0', 'aria-label': t.graph, role: 'region' }, diagram);
  const rows = { callers: new Map(), current: new Map(), callees: new Map() };
  const connections = [];
  const centerIds = new Set(graph.center.functions.map(fn => fn.id));
  const connected = new Set(graph.edges.flatMap(({ from, to }) => [from, to]));
  let active = null;

  function highlight(row) {
    if (active === row) return;
    active = row;
    diagram.classList.toggle('has-highlight', Boolean(row));
    const related = new Set(row ? [row] : []);
    for (const { from, to, path, badge } of connections) {
      const on = Boolean(row && (from === row || to === row));
      path.classList.toggle('related', on);
      badge?.classList.toggle('related', on);
      if (on) {
        related.add(from);
        related.add(to);
      }
    }
    for (const map of Object.values(rows)) {
      for (const { node } of map.values()) node.classList.toggle('related', related.has(node));
    }
  }

  function card(file, side) {
    const title = button(basename(file.path), 'file', () => jump(file.path), {
      className: 'graph-file-title', title: file.path, 'aria-label': file.path,
    });
    const folder = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
    const result = el('article', { class: `graph-card ${side}` },
      el('div', { class: 'graph-card-heading' }, title, folder && el('div', { class: 'graph-file-path' }, folder)));
    for (const fn of file.functions) {
      const name = fn.kind === 'module' ? t.module : fn.name;
      const picked = selection?.path === file.path && fn.line >= selection.start && fn.line <= selection.end;
      const node = button('', null, () => jump(file.path, fn.line), {
        className: `function-row${connected.has(fn.id) ? '' : ' disconnected'}`,
        title: `${name} · ${t.line(fn.line)}`, 'aria-current': picked ? 'true' : null,
        'data-function': fn.id
      });
      node.append(el('span', { class: 'function-dot' }), el('span', { class: 'function-name' }, name),
        el('span', { class: 'function-line' }, String(fn.line)));
      result.append(node);
      rows[side].set(fn.id, { node, file: file.path });
      node.addEventListener('mouseenter', () => highlight(node));
      node.addEventListener('mouseleave', () => highlight(document.activeElement.closest('.function-row')));
      node.addEventListener('focus', () => highlight(node));
      node.addEventListener('blur', () => highlight(node.matches(':hover') ? node : null));
    }
    return result;
  }

  function column(side, files, glyph) {
    return el('div', { class: `graph-column ${side}` }, el('h2', {}, icon(glyph), t[side]),
      ...(files.length ? files.map(file => card(file, side)) : [el('div', { class: 'graph-none' }, t.none)]));
  }
  const lanes = [['callers', graph.callers, 'back'], ['current', [graph.center], 'code'], ['callees', graph.callees, 'forward']]
    .map(([side, files, glyph]) => {
      const node = column(side, files, glyph);
      const control = button(t[side], glyph, () => {
        scroller.scrollLeft = laneOffset(node);
      }, { iconOnly: true, 'aria-pressed': 'false' });
      laneNav.append(control);
      diagram.append(node);
      return { node, control };
    });
  const current = lanes[1].node;
  function laneOffset(node) {
    return Math.max(0, Math.min(scroller.scrollWidth - scroller.clientWidth,
      node.offsetLeft + node.offsetWidth / 2 - scroller.clientWidth / 2));
  }
  function syncLanes() {
    laneNav.hidden = scroller.scrollWidth <= scroller.clientWidth + 1;
    if (laneNav.hidden) return;
    const active = lanes.reduce((closest, lane) =>
      Math.abs(laneOffset(lane.node) - scroller.scrollLeft) < Math.abs(laneOffset(closest.node) - scroller.scrollLeft)
        ? lane : closest, lanes[1]);
    lanes.forEach(lane => lane.control.setAttribute('aria-pressed', String(lane === active)));
  }
  scroller.addEventListener('scroll', syncLanes, { passive: true });
  const footer = el('footer', { class: 'graph-footer' },
    graph.unresolvedCalls > 0 ? t.unresolved(graph.unresolvedCalls) : '',
    graph.truncated ? el('span', {}, t.graphTruncated) : null);
  root.append(legend, scroller);
  if (graph.unresolvedCalls || graph.truncated) root.append(footer);

  let loopIndex = 0;
  for (const edge of graph.edges) {
    const fromCenter = centerIds.has(edge.from);
    const toCenter = centerIds.has(edge.to);
    const from = rows[fromCenter ? 'current' : 'callers'].get(edge.from);
    const to = rows[toCenter ? 'current' : 'callees'].get(edge.to);
    if (!from || !to) continue;
    const loop = fromCenter && toCenter ? loopIndex++ : null;
    const path = svg('path', { class: `wire ${edge.certainty}` });
    wires.append(path);
    let badge;
    if (edge.lines.length === 1) {
      const go = () => jump(from.file, edge.lines[0]);
      path.classList.add('clickable');
      path.addEventListener('click', go);
      badge = button('1', null, go, {
        className: 'call-badge', title: t.callSite(from.file, edge.lines[0]), 'aria-label': t.callSite(from.file, edge.lines[0]),
      });
    } else if (edge.lines.length > 1) {
      badge = el('span', { class: 'call-badge', title: t.callSites(edge.lines.length) }, String(edge.lines.length));
    }
    if (badge) badges.append(badge);
    connections.push({ from: from.node, to: to.node, path, badge, loop });
  }

  let frame = 0;
  let centered = false;
  function layout() {
    frame = 0;
    if (!root.isConnected) return;
    const origin = diagram.getBoundingClientRect();
    const positions = [];
    for (const { from, to, path, badge, loop } of connections) {
      const first = from.getBoundingClientRect();
      const last = to.getBoundingClientRect();
      const x1 = first.right - origin.left;
      const x2 = (loop === null ? last.left : last.right) - origin.left;
      let y1 = first.top - origin.top + first.height / 2;
      let y2 = last.top - origin.top + last.height / 2;
      let bend;
      if (loop === null) {
        bend = (x1 + x2) / 2;
      } else {
        if (from === to) {
          y1 -= 5;
          y2 += 5;
        }
        bend = x1 + 30 + (loop % 4) * 12;
      }
      path.setAttribute('d', `M ${x1} ${y1} C ${bend} ${y1}, ${bend} ${y2}, ${x2} ${y2}`);
      if (badge) {
        const points = [.5, .34, .67, .21, .79].map(t => {
          const u = 1 - t;
          return [u ** 3 * x1 + 3 * u * t * bend + t ** 3 * x2, (u ** 3 + 3 * u ** 2 * t) * y1 + (3 * u * t ** 2 + t ** 3) * y2];
        });
        const [x, y] = points.find(([x, y]) => positions.every(([a, b]) => Math.hypot(x - a, y - b) >= 17)) ?? points[0];
        positions.push([x, y]);
        badge.style.left = `${x}px`;
        badge.style.top = `${y}px`;
      }
    }
    if (!centered && scroller.clientWidth) {
      scroller.scrollLeft = position?.[0] ?? laneOffset(current);
      if (position) scroller.scrollTop = position[1];
      centered = true;
    }
    syncLanes();
  }
  const observer = new ResizeObserver(() => {
    if (!frame) frame = requestAnimationFrame(layout);
  });
  observer.observe(diagram);
  observer.observe(scroller);
  return { root, destroy() { observer.disconnect(); cancelAnimationFrame(frame); } };
}
