import { button, el, setLabel } from './dom.mjs';

const kinds = ['all', 'pr', 'commit'];
const all = { kind: 'all' };
const id = (view) => view.kind === 'pr' ? `#${view.number}` : (view.sha ?? view.head).slice(0, 7);
const target = (row) => row.kind === 'pr' ? { kind: 'pr', number: row.number } : { kind: 'commit', sha: row.sha };

export function scopeKey(workspace) {
  const view = workspace?.view ?? all;
  return JSON.stringify([workspace?.root, view.kind, view.number, view.base, view.head]);
}

export function createScope({ get, tree, api, change, setListing, resetFilter, showSidebar }) {
  let kind = null, options = [], phase = '', error, retry, cursor = 0, generation = 0;
  const segments = Object.fromEntries(kinds.map((key) => [key, button('', null, () => {
    const { workspace, tree: model } = get();
    const view = workspace.data?.view ?? all;
    if (key === 'all' || (key === view.kind && (model.listing === 'all' || kind && kind !== key))) {
      if (view.kind !== 'all') setListing(key === 'all' ? 'all' : 'changed');
      close();
    } else browse(key);
  })]));
  const control = el('div', { class: 'scope-control', role: 'group', hidden: true }, ...Object.values(segments));
  const title = el('span', { class: 'scope-title' });
  const count = el('span', { class: 'scope-count' });
  const revision = button('', 'down', () => browse(get().workspace.data.view.kind), { className: 'scope-revision' });
  revision.prepend(title, count);
  const clear = button('', 'close', () => apply(all), { className: 'icon-button scope-clear', iconOnly: true });
  const summary = el('div', { class: 'scope-summary', hidden: true }, revision, clear);
  const chip = button('', null, () => showSidebar(), { className: 'scope-chip', hidden: true });
  const list = el('div', { class: 'scope-options', id: 'scope-options', role: 'listbox', tabindex: '0', hidden: true });
  const message = el('span', { class: 'scope-error-text', role: 'status' });
  const tryAgain = button('', null, () => retry?.());
  const status = el('div', { class: 'scope-status', hidden: true }, message, tryAgain);
  let visible = [];

  function close(focus = false) {
    const previous = kind;
    generation++;
    kind = null;
    phase = '';
    error = null;
    retry = null;
    if (previous) resetFilter();
    render();
    if (focus && previous) segments[previous].focus();
  }

  async function browse(key) {
    if (phase === 'saving') return;
    const request = ++generation;
    kind = key;
    phase = 'loading';
    options = [];
    cursor = 0;
    error = null;
    resetFilter();
    list.scrollTop = 0;
    render();
    tree.input.focus();
    try {
      const rows = await api(`scopes?kind=${key}`);
      if (request !== generation) return;
      options = rows;
      phase = 'ready';
    } catch (failure) {
      if (request !== generation) return;
      phase = 'error';
      error = failure.code ?? 'internal';
      retry = () => browse(key);
    }
    render();
  }

  async function apply(scope) {
    if (phase === 'saving') return;
    const request = ++generation;
    phase = 'saving';
    error = null;
    render();
    try {
      await change(scope);
      if (request !== generation) return;
      close();
      (scope.kind === 'all' ? segments.all : tree.input).focus();
    } catch (failure) {
      if (request !== generation) return;
      phase = 'error';
      error = failure.code ?? 'internal';
      retry = () => apply(scope);
      render();
    }
  }

  function rowsFor(query) {
    const normalized = query.toLowerCase();
    const rows = options.filter((row) => [row.title, row.author, row.sha, row.number, id(row)]
      .some((value) => String(value ?? '').toLowerCase().includes(normalized)));
    const number = /^#?[0-9]+$/.test(query) ? Number(query.replace(/^#/, '')) : 0;
    if (kind === 'pr' && Number.isSafeInteger(number) && number > 0 && !rows.some((row) => row.number === number)) {
      return [{ kind, number, direct: true }, ...rows];
    }
    if (kind === 'commit' && /^[a-f0-9]{4,64}$/i.test(query) &&
      !rows.some((row) => row.sha === normalized || row.sha.startsWith(normalized))) {
      return [{ kind, sha: query, direct: true }, ...rows];
    }
    return rows;
  }

  function render() {
    const { workspace, tree: model, t } = get();
    const view = workspace.data?.view ?? all;
    const labels = t.scope;
    const selected = kind ?? (model.listing === 'all' ? 'all' : view.kind);
    control.hidden = !workspace.data?.isGit;
    control.setAttribute('aria-label', labels.label);
    for (const key of kinds) {
      segments[key].textContent = labels[key];
      const name = view.kind !== 'all' && key === 'all' ? labels.allFiles(view.kind, id(view))
        : key !== 'all' && key === view.kind ? labels.changedFiles(key, id(view)) : labels[key];
      setLabel(segments[key], name);
      segments[key].setAttribute('aria-pressed', String(key === selected));
      segments[key].disabled = phase === 'saving';
    }
    summary.hidden = Boolean(kind) || view.kind === 'all';
    chip.hidden = view.kind === 'all';
    if (view.kind !== 'all') {
      title.textContent = `${id(view)} ${view.title}`;
      revision.title = title.textContent;
      count.textContent = labels.count(view.changes.length);
      setLabel(clear, labels.close(view.kind, id(view)));
      clear.disabled = revision.disabled = phase === 'saving';
      chip.textContent = view.kind === 'pr' ? `PR ${id(view)}` : id(view);
      chip.title = labels.showFiles(chip.textContent);
      setLabel(chip, chip.title);
    }
    list.hidden = !kind;
    tree.tree.hidden = Boolean(kind);
    tree.note.hidden = Boolean(kind);
    if (kind) {
      tree.input.placeholder = labels.filter[kind];
      tree.input.setAttribute('aria-label', tree.input.placeholder);
      list.setAttribute('aria-label', labels[kind]);
    }
    visible = kind ? rowsFor(tree.input.value.trim()) : [];
    cursor = Math.max(0, Math.min(cursor, visible.length - 1));
    list.replaceChildren(...visible.map((row, i) => {
      const name = row.direct ? labels.open(row.kind === 'pr' ? id(row) : row.sha) : `${id(row)} ${row.title}`;
      const option = el('div', { class: 'scope-option', role: 'option', id: `scope-option-${i}`,
        'aria-selected': String(cursor === i), title: row.sha ? `${name} (${row.sha})` : name, 'data-option': i },
      el('span', { class: 'scope-option-title' }, name),
      row.author && el('span', { class: 'scope-author' }, row.author));
      return option;
    }));
    if (visible.length) list.setAttribute('aria-activedescendant', `scope-option-${cursor}`);
    else list.removeAttribute('aria-activedescendant');
    const note = error ? labels.errors[error] ?? labels.errors.internal :
      phase === 'loading' || phase === 'saving' ? t.loading : kind && !visible.length ? labels.noMatches : '';
    message.textContent = note;
    message.title = note;
    status.hidden = !note;
    tryAgain.hidden = !error;
    tryAgain.textContent = t.retry;
  }

  function keydown(event) {
    if (!kind || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && phase !== 'saving') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (visible[cursor]) apply(target(visible[cursor]));
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) &&
      (event.currentTarget === list || event.key.startsWith('Arrow'))) {
      event.preventDefault();
      if (event.currentTarget === list) {
        cursor = event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1 : cursor + (event.key === 'ArrowDown' ? 1 : -1);
      } else if (event.key === 'ArrowUp') cursor = visible.length - 1;
      render();
      list.focus({ preventScroll: true });
      list.children[cursor]?.scrollIntoView({ block: 'nearest' });
    }
  }

  list.addEventListener('click', (event) => {
    const index = event.target.closest('[data-option]')?.dataset.option;
    if (index !== undefined) apply(target(visible[Number(index)]));
  });
  list.addEventListener('keydown', keydown);
  tree.input.addEventListener('keydown', keydown);
  tree.input.addEventListener('input', () => { if (kind) { cursor = 0; list.scrollTop = 0; render(); } });
  return { control, summary, chip, list, status, render, close, choosing: () => Boolean(kind) };
}

export function createChangeNav({ get, jump }) {
  let file, groups = [], cursor = 0;
  const previous = button('', 'back', () => move(-1), { iconOnly: true });
  const next = button('', 'forward', () => move(1), { iconOnly: true });
  const count = el('span', { 'aria-live': 'polite' });
  const root = el('div', { class: 'change-nav', hidden: true }, previous, count, next);
  const deleted = el('span', { class: 'deleted-label', hidden: true });
  function render() {
    const { file: current, tab, t } = get();
    if (file !== current.data) {
      file = current.data;
      groups = [];
      cursor = 0;
      for (const mark of file?.marks ?? []) {
        const last = groups.at(-1);
        if (last && mark.start <= last.end + 1) last.end = Math.max(last.end, mark.end);
        else groups.push({ start: mark.start, end: mark.end });
      }
    }
    root.hidden = tab !== 'code' || !groups.length;
    deleted.hidden = !file?.deleted;
    deleted.textContent = t.scope.status.deleted;
    count.textContent = `${cursor + 1}/${groups.length}`;
    count.setAttribute('aria-label', t.scope.position(cursor + 1, groups.length));
    setLabel(previous, t.scope.previous);
    setLabel(next, t.scope.next);
    previous.disabled = cursor === 0;
    next.disabled = cursor >= groups.length - 1;
  }
  function first() {
    const line = groups[0]?.start;
    if (line !== undefined) jump(Math.max(1, line));
  }
  function move(step) {
    if (root.hidden || !groups.length) return false;
    cursor = Math.max(0, Math.min(groups.length - 1, cursor + step));
    jump(Math.max(1, groups[cursor].start), true);
    render();
    return true;
  }
  return { root, deleted, render, first, move };
}
