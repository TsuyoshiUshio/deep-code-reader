import { basename, el, icon } from './dom.mjs';

const rowHeight = 28;
const limit = 150;
const extensionGroup = path => {
  const ext = path.split('.').pop().toLowerCase();
  if (/^(ts|tsx|js|jsx|mjs|cjs)$/.test(ext)) return 'script';
  if (/^(py|cs|java|go|rs|rb|swift|kt)$/.test(ext)) return 'language';
  if (/^(json|yaml|yml|toml|xml|lock)$/.test(ext)) return 'data';
  if (/^(css|sass|scss|html|svg)$/.test(ext)) return 'style';
  return 'text';
};

function indexTree(paths) {
  const root = { children: new Map() };
  const filePaths = new Set(paths);
  const lookup = new Map();
  for (const path of paths) {
    const parts = path.split('/');
    let parent = root;
    let prefix = '';
    parts.forEach((label, i) => {
      prefix += (prefix ? '/' : '') + label;
      const folder = i < parts.length - 1;
      const slot = folder ? `${label}/` : label;
      if (!parent.children.has(slot)) {
        parent.children.set(slot, { key: folder && filePaths.has(prefix) ? `${prefix}/` : prefix,
          label, children: folder ? new Map() : null });
      }
      parent = parent.children.get(slot);
    });
  }
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  function compact(node, parents) {
    let tail = node;
    let label = node.label;
    while (tail.children?.size === 1 && tail.children.values().next().value.children) {
      tail = tail.children.values().next().value;
      label += `/${tail.label}`;
    }
    const entry = { key: tail.key, label, parents, level: parents.length + 1, children: null };
    if (tail.children) entry.children = sort(tail.children).map(child => compact(child, [...parents, entry.key]));
    else lookup.set(entry.key, entry);
    return entry;
  }
  const sort = children => [...children.values()].sort((a, b) =>
    Number(Boolean(b.children)) - Number(Boolean(a.children)) || collator.compare(a.label, b.label));
  return { roots: sort(root.children).map(node => compact(node, [])), lookup,
    search: paths.map(path => ({ path, full: path.toLowerCase(), name: basename(path).toLowerCase() })) };
}

function fuzzy(value, query) {
  let match = -1;
  let start = 0;
  for (const letter of query) {
    const next = value.indexOf(letter, match + 1);
    if (next < 0) return Infinity;
    if (match < 0) start = next;
    match = next;
  }
  return (match - start + 1 - query.length) * 4 + start + value.length / 200;
}

function searchFiles(index, raw) {
  const query = raw.trim().toLowerCase();
  const matches = [];
  for (const { path, full, name } of index.search) {
    const exact = name.indexOf(query);
    const pathExact = full.indexOf(query);
    const score = exact === 0 ? name.length / 200
      : exact > 0 ? 10 + exact + name.length / 200
      : pathExact >= 0 ? 30 + pathExact + full.length / 200
      : 60 + Math.min(fuzzy(name, query), fuzzy(full, query) + 12);
    if (Number.isFinite(score)) matches.push({ path, score });
  }
  matches.sort((a, b) => a.score - b.score);
  return { capped: matches.length > limit, rows: matches.slice(0, limit).map(({ path }) => ({
    key: path, label: basename(path), context: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '',
    level: 1, children: null,
  })) };
}

export function createTree({ get, update, open, choosing }) {
  const input = el('input', { type: 'search', spellcheck: 'false', autocomplete: 'off', id: 'file-filter' });
  const shortcut = el('kbd', { 'aria-hidden': 'true' });
  const filter = el('div', { class: 'filter' }, icon('search'), input, shortcut);
  const space = el('div', { class: 'tree-space', role: 'presentation' });
  const tree = el('div', { role: 'tree', class: 'tree', tabindex: '0', id: 'file-tree' }, space);
  const note = el('div', { class: 'tree-note', role: 'status' });
  let index = indexTree([]);
  let indexedWorkspace;
  let indexedListing;
  let rows = [];
  let positions = new Map();
  let windowStart = -1;
  let windowEnd = -1;
  let capped = false;
  let changes = new Map();
  let changedParents = new Set();
  const isExpanded = (model, key) => model.expanded.get(key) ?? changedParents.has(key);

  function populate(force = false) {
    const start = Math.max(0, Math.floor(tree.scrollTop / rowHeight) - 6);
    const end = Math.min(rows.length, start + Math.ceil(tree.clientHeight / rowHeight) + 13);
    if (!force && start === windowStart && end === windowEnd) return;
    windowStart = start;
    windowEnd = end;
    const { tree: model, file, t } = get();
    const active = positions.get(model.active) ?? 0;
    const indexes = Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i);
    if (rows[active] && !indexes.includes(active)) indexes.push(active);
    const items = indexes.map(i => {
      const { entry, position = i + 1, size = rows.length } = rows[i];
      const expanded = isExpanded(model, entry.key);
      const selected = !entry.children && file.path === entry.key;
      const change = !entry.children && changes.get(entry.key);
      const dot = entry.children && !expanded && changedParents.has(entry.key);
      const status = dot ? t.scope.containsChanges : change && t.scope.status[change.status];
      const mark = entry.children
        ? el('span', { class: `folder-mark${expanded ? ' expanded' : ''}` }, icon('forward'), icon('folder'))
        : el('span', { class: `file-mark ${extensionGroup(entry.key)}`, 'aria-hidden': 'true' }, icon('file'));
      const row = el('div', { class: `tree-row${active === i ? ' active' : ''}${change?.status === 'deleted' ? ' deleted' : ''}`, role: 'treeitem', id: `tree-row-${i}`,
        'aria-level': entry.level, 'aria-posinset': position, 'aria-setsize': size,
        'aria-expanded': entry.children ? String(expanded) : null, 'aria-selected': entry.children ? null : String(selected),
        title: change?.from ? `${change.from} → ${entry.key}` : entry.key,
        'aria-label': status ? `${entry.label}, ${status}` : null, 'data-index': i },
      mark, el('span', { class: 'tree-label' }, entry.label),
      entry.context && el('span', { class: 'tree-context' }, entry.context),
      dot && el('span', { class: 'tree-change-dot', 'aria-hidden': 'true' }),
      change && el('span', { class: `tree-status ${change.status}`, 'aria-hidden': 'true', title: status }, t.scope.letters[change.status]));
      row.style.setProperty('--depth', entry.level - 1);
      row.style.top = `${i * rowHeight}px`;
      return row;
    });
    space.replaceChildren(...items);
    if (rows[active]) tree.setAttribute('aria-activedescendant', `tree-row-${active}`);
    else tree.removeAttribute('aria-activedescendant');
  }

  function rebuild() {
    const { tree: model } = get();
    rows = [];
    if (model.query.trim()) {
      const filtered = searchFiles(index, model.query);
      rows = filtered.rows.map(entry => ({ entry }));
      capped = filtered.capped;
    } else {
      capped = false;
      function visit(entries) {
        entries.forEach((entry, i) => {
          rows.push({ entry, position: i + 1, size: entries.length });
          if (entry.children && isExpanded(model, entry.key)) visit(entry.children);
        });
      }
      visit(index.roots);
    }
    positions = new Map(rows.map(({ entry }, i) => [entry.key, i]));
    space.style.height = `${rows.length * rowHeight}px`;
  }

  function render({ rebuildRows = false, reveal = false } = {}) {
    const { workspace, file, tree: model, t } = get();
    if (indexedWorkspace !== workspace.data || indexedListing !== model.listing) {
      indexedWorkspace = workspace.data;
      indexedListing = model.listing;
      changes = new Map(indexedWorkspace?.view?.changes?.map((change) => [change.path, change]));
      const files = indexedWorkspace?.view?.changes && model.listing === 'changed' ? [...changes.keys()] : indexedWorkspace?.files ?? [];
      index = indexTree(files);
      changedParents = new Set();
      for (const path of changes.keys()) {
        for (const parent of index.lookup.get(path).parents) changedParents.add(parent);
      }
      rebuildRows = true;
    }
    if (reveal && !model.query) {
      const current = index.lookup.get(file.path);
      if (current) {
        const currentModel = get().tree;
        const expanded = new Map(currentModel.expanded);
        for (const parent of current.parents) if (!isExpanded(currentModel, parent)) expanded.set(parent, true);
        update({ tree: { ...currentModel, active: current.key, expanded } });
        rebuildRows = true;
      }
    }
    if (rebuildRows) rebuild();
    if (reveal) scrollTo(positions.get(get().tree.active));
    shortcut.textContent = t.findShortcut;
    if (!choosing()) {
      input.placeholder = t.filter;
      input.setAttribute('aria-label', t.filterHint);
    }
    tree.setAttribute('aria-label', t.files);
    note.textContent = !rows.length && model.query.trim() ? t.noMatches : capped ? t.moreMatches :
      workspace.data?.truncated && (!workspace.data.view?.changes || model.listing === 'all') ? t.listTruncated : '';
    populate(true);
  }

  function scrollTo(i) {
    if (i === undefined || i < 0 || !tree.clientHeight) return;
    const top = i * rowHeight;
    if (top < tree.scrollTop) tree.scrollTop = top;
    else if (top + rowHeight > tree.scrollTop + tree.clientHeight) tree.scrollTop = top + rowHeight - tree.clientHeight;
  }

  function activate(i) {
    const entry = rows[i]?.entry;
    if (!entry) return;
    update({ tree: { ...get().tree, active: entry.key } });
    scrollTo(i);
    populate(true);
  }

  function expand(entry, yes) {
    const model = get().tree;
    const expanded = new Map(model.expanded).set(entry.key, yes);
    update({ tree: { ...model, expanded, active: entry.key } });
    render({ rebuildRows: true });
  }

  function choose(entry) {
    if (!entry) return;
    if (entry.children) expand(entry, !isExpanded(get().tree, entry.key));
    else open(entry.key);
  }

  input.addEventListener('input', () => {
    if (choosing()) return;
    update({ tree: { ...get().tree, query: input.value, active: null } });
    tree.scrollTop = 0;
    render({ rebuildRows: true, reveal: !input.value });
  });
  input.addEventListener('keydown', event => {
    if (choosing() || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!rows.length) return;
      activate(positions.get(get().tree.active) ?? (event.key === 'ArrowUp' ? rows.length - 1 : 0));
      tree.focus({ preventScroll: true });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(rows[positions.get(get().tree.active) ?? 0]?.entry);
    }
  });
  tree.addEventListener('scroll', () => populate());
  new ResizeObserver(() => {
    if (tree.clientHeight && !get().tree.query) scrollTo(positions.get(get().tree.active));
    populate();
  }).observe(tree);
  tree.addEventListener('click', event => {
    const target = event.target.closest('[data-index]');
    if (!target) return;
    const i = Number(target.dataset.index);
    tree.focus({ preventScroll: true });
    activate(i);
    choose(rows[i].entry);
  });
  tree.addEventListener('keydown', event => {
    const i = positions.get(get().tree.active) ?? 0;
    const entry = rows[i]?.entry;
    if (!entry) return;
    const expanded = isExpanded(get().tree, entry.key);
    switch (event.key) {
      case 'ArrowDown': activate(Math.min(rows.length - 1, i + 1)); break;
      case 'ArrowUp': activate(Math.max(0, i - 1)); break;
      case 'Home': activate(0); break;
      case 'End': activate(rows.length - 1); break;
      case 'ArrowRight':
        if (entry.children) expanded ? activate(i + 1) : expand(entry, true);
        break;
      case 'ArrowLeft':
        if (entry.children && expanded) expand(entry, false);
        else if (entry.parents?.length) activate(positions.get(entry.parents.at(-1)));
        break;
      case ' ':
      case 'Enter': choose(entry); break;
      default: return;
    }
    event.preventDefault();
  });
  return { filter, input, tree, note, render, clear() { input.value = ''; } };
}
