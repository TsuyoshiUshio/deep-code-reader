import { button, el, icon, setLabel } from './dom.mjs';
import { followWorkspaceLink } from './preview.mjs';
import { scopeKey } from './scope.mjs';

const fits = (thread, file) => file?.kind === 'code' && thread.path === file.path && thread.range &&
  thread.range.end <= file.lines.length && (thread.side === 'base') === Boolean(file.deleted);
const excerpt = html => new DOMParser().parseFromString(html, 'text/html').body.textContent.replace(/\s+/g, ' ').trim().slice(0, 160);
const fresh = key => ({
  key, threads: [], moved: false, error: null, request: 0, loading: false, visible: false, all: false,
  open: new Set(), expanded: new Set(), unplaced: new Set(), drafts: new Map(), pending: new Set(), errors: new Map(),
});

export function createComments({ get, api, code, openFile, canWrite }) {
  let state = fresh(null);
  let composing = null;
  let held = null;
  const top = button('', null, () => toggle(!state.visible), {
    className: 'comment-control review-comments', id: 'review-comments', hidden: true, 'aria-controls': 'comment-picker',
  });
  const fileToggle = button('', null, toggleFile, { className: 'comment-control', id: 'file-comments', hidden: true });
  const picker = el('section', { class: 'workspace-picker comment-picker', id: 'comment-picker', hidden: true });
  const strings = () => get().t.comments;
  const currentFile = () => get().file.data;
  const inline = () => state.threads.filter(thread => fits(thread, currentFile()));
  const errorText = error => get().t.scope.errors[error] ?? strings().loadFailed;

  function accept(workspace) {
    const key = workspace.view.kind === 'all' ? null : scopeKey(workspace);
    if (key !== state.key) {
      state = fresh(key);
      composing = null;
      held = null;
    }
    if (key && !state.loading && !state.error) load();
    else render();
  }

  async function load() {
    const scope = state;
    if (!scope.key) return;
    const request = ++scope.request;
    scope.loading = true;
    scope.error = null;
    render();
    try {
      const { threads, moved } = await api('comments');
      if (state !== scope || request !== scope.request) return;
      Object.assign(scope, { threads, moved });
      scope.unplaced.clear();
    } catch (error) {
      if (state !== scope || request !== scope.request) return;
      scope.error = error.code ?? 'load_failed';
    }
    scope.loading = false;
    render();
  }

  async function write(thread, action, body) {
    const scope = state;
    if (scope.pending.has(thread.id) || !canWrite()) return;
    scope.pending.add(thread.id);
    scope.errors.delete(thread.id);
    render(thread.range?.end);
    try {
      await api(`comments/${action}`, { id: thread.id, ...body });
      if (state !== scope) return;
      if (action === 'reply') scope.drafts.delete(thread.id);
    } catch (error) {
      if (state !== scope) return;
      scope.errors.set(thread.id, error.code ?? 'comment_failed');
    }
    await load();
    if (state !== scope) return;
    scope.pending.delete(thread.id);
    render(thread.range?.end);
  }

  function toggle(show, focus = true) {
    if (show === state.visible) return false;
    state.visible = show;
    renderPicker();
    if (focus) (show ? picker.querySelector('button') : top)?.focus({ preventScroll: true });
    return true;
  }

  function toggleFile() {
    const items = inline();
    const open = !items.some(thread => state.open.has(thread.id));
    for (const { id } of items) {
      if (open) state.open.add(id);
      else state.open.delete(id);
    }
    const visible = code.scroll.getBoundingClientRect();
    const first = items.find(thread => {
      const rect = code.root.querySelector(`[data-line="${thread.range.end}"]`)?.getBoundingClientRect();
      return rect?.top >= visible.top && rect.bottom <= visible.bottom;
    });
    render(first?.range.end);
  }

  function card(thread, { collapse, focusKey }) {
    const { id, comments, resolved, url } = thread;
    const labels = strings();
    const pending = state.pending.has(id);
    const host = url && new URL(url).hostname;
    const link = url && el('a', { class: 'comment-host', href: url, target: '_blank', rel: 'noopener noreferrer' },
      host === 'dev.azure.com' || host.endsWith('.visualstudio.com') ? labels.azdo : labels.github);
    const authorName = author => author || labels.unknown;
    const header = collapse && button(authorName(comments[0]?.author), 'minimize', collapse, {
      className: 'comment-collapse', 'aria-label': labels.collapse(authorName(comments[0]?.author)),
      'data-comment-focus': focusKey('collapse'),
    });
    const time = date => {
      const when = new Date(date);
      return Number.isFinite(when.valueOf()) && el('time', { datetime: date },
        new Intl.DateTimeFormat(get().lang, { dateStyle: 'medium' }).format(when));
    };
    const messages = comments.map(({ author, date, html }, index) => {
      const body = el('div', { class: 'comment-body' });
      body.innerHTML = html;
      body.addEventListener('click', event => followWorkspaceLink(event, thread.path ?? '', (...args) => {
        toggle(false, false);
        openFile(...args);
      }));
      return el('div', { class: 'comment-message' },
        (!header || index > 0) && el('div', { class: 'comment-byline' }, el('strong', {}, authorName(author)), time(date)), body);
    });
    const resolve = thread.canResolve && button(resolved ? labels.reopen : labels.resolve, resolved ? null : 'check',
      () => write(thread, 'resolve', { resolved: !resolved }), {
        disabled: pending, 'data-comment-focus': focusKey('resolve'),
      });
    const actions = el('div', { class: 'comment-actions' }, resolve);
    let field;
    if (thread.canReply) {
      field = el('textarea', { rows: 2, maxlength: 60_000, placeholder: labels.replyPlaceholder, 'aria-label': labels.replyPlaceholder,
        readonly: pending, 'data-comment-focus': focusKey('draft') });
      field.value = state.drafts.get(id) ?? '';
      const send = () => {
        if (field.value.trim() && !pending) write(thread, 'reply', { text: field.value });
      };
      const submit = button(labels.reply, 'send', send, { className: 'primary', 'data-comment-focus': focusKey('reply') });
      submit.disabled = pending || !field.value.trim();
      field.addEventListener('input', () => {
        state.drafts.set(id, field.value);
        submit.disabled = pending || !field.value.trim();
      });
      field.addEventListener('compositionstart', () => { composing = field; });
      field.addEventListener('compositionend', () => {
        composing = null;
        state.drafts.set(id, field.value);
        if (!held) return;
        const { anchor } = held;
        held = null;
        render(anchor);
      });
      field.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        send();
      });
      actions.prepend(submit);
    }
    const failure = state.errors.get(id);
    return el('article', { class: 'comment-card', 'data-thread': id, 'aria-busy': String(pending) },
      (header || link) && el('div', { class: 'comment-card-head' },
        header && el('div', { class: 'comment-byline' }, header, time(comments[0]?.date)), link),
      ...messages, field, (resolve || field) && actions,
      failure && el('p', { class: 'comment-error', role: 'status' }, errorText(failure)));
  }

  function anchorFor(thread) {
    const workspace = get().workspace.data;
    if (state.unplaced.has(thread.id) || !thread.range || !thread.path || !workspace.files.includes(thread.path)) return false;
    const file = currentFile();
    if (file?.path === thread.path) return fits(thread, file);
    return (thread.side === 'base') === workspace.view.changes.some(change => change.path === thread.path && change.status === 'deleted');
  }

  async function choose(thread) {
    if (!anchorFor(thread)) {
      if (!state.expanded.delete(thread.id)) state.expanded.add(thread.id);
      renderPicker();
      return;
    }
    const scope = state;
    await openFile(thread.path, null, { at: thread.range.end, flash: true, focusTab: true });
    if (state !== scope || get().file.path !== thread.path) return;
    if (!fits(thread, currentFile())) {
      state.unplaced.add(thread.id);
      state.expanded.add(thread.id);
      renderPicker();
      return;
    }
    state.open.add(thread.id);
    toggle(false, false);
    render(thread.range.end);
    code.land(thread.range.end, false);
  }

  function preserveFocus(root, paint) {
    const old = document.activeElement;
    const key = root.contains(old) && old.dataset.commentFocus;
    const caret = key && old instanceof HTMLTextAreaElement && [old.selectionStart, old.selectionEnd, old.selectionDirection];
    paint();
    if (!key || old.isConnected) return;
    const next = [...root.querySelectorAll('[data-comment-focus]')].find(node => node.dataset.commentFocus === key);
    next?.focus({ preventScroll: true });
    if (caret) next?.setSelectionRange(...caret);
  }

  function renderPicker() {
    if (composing?.isConnected) {
      held ??= {};
      return;
    }
    const labels = strings();
    top.setAttribute('aria-expanded', String(state.visible));
    picker.hidden = !state.visible;
    if (!state.visible) return;
    picker.setAttribute('aria-label', labels.title);
    const reload = button(labels.reload, null, load, { disabled: state.loading, 'data-comment-focus': 'reload' });
    const filter = button(state.all ? labels.unresolved : labels.all, null, () => {
      state.all = !state.all;
      renderPicker();
    }, { 'data-comment-focus': 'filter', 'aria-pressed': String(state.all) });
    const list = el('div', { class: 'comment-list' });
    const threads = state.threads.filter(thread => state.all || thread.resolved !== true);
    let group;
    for (const thread of threads) {
      if (group !== thread.file) list.append(el('h3', {}, (group = thread.file) ?? labels.general));
      const placed = anchorFor(thread);
      const expanded = !placed && state.expanded.has(thread.id);
      const label = [thread.comments[0]?.author || labels.unknown, thread.range && labels.line(thread.range.end),
        thread.resolved && labels.resolved, thread.outdated ? labels.outdated : thread.side === 'base' ? labels.base : null].filter(Boolean).join(' · ');
      const row = button(label, placed ? 'forward' : expanded ? 'minimize' : 'down', () => choose(thread), {
        className: 'comment-list-row', 'data-comment-focus': `entry:${thread.id}`, 'aria-expanded': placed ? null : String(expanded),
      });
      if (!expanded) row.append(el('span', { class: 'comment-excerpt' }, excerpt(thread.comments[0]?.html ?? '')));
      list.append(row);
      if (expanded) list.append(card(thread, { focusKey: control => `picker:${thread.id}:${control}` }));
    }
    const note = state.error ? errorText(state.error) : state.moved ? labels.moved : !threads.length && !state.loading ? labels.empty : '';
    preserveFocus(picker, () => picker.replaceChildren(...[
      el('div', { class: 'comment-picker-head' }, el('strong', {}, labels.title), filter, reload),
      note && el('p', { class: state.error ? 'comment-error' : 'comment-note', role: 'status' }, note),
      state.error && button(get().t.retry, null, load, { className: 'primary' }),
      state.loading && el('p', { class: 'comment-note', role: 'status' }, get().t.loading),
      list,
    ].filter(Boolean)));
  }

  function render(anchor) {
    if (composing?.isConnected) {
      held = { anchor };
      return;
    }
    const labels = strings();
    const count = state.threads.filter(thread => thread.resolved !== true).length;
    top.hidden = !state.key;
    top.dataset.warning = String(Boolean(state.error));
    top.replaceChildren(icon('comment'), el('span', {}, state.error ? '!' : String(count)));
    setLabel(top, state.error ? labels.loadFailed : labels.total(count));
    renderPicker();
    const items = state.key ? inline() : [];
    const openCount = items.filter(thread => state.open.has(thread.id)).length;
    const active = get().tab === 'code';
    fileToggle.hidden = !active || !items.length;
    fileToggle.setAttribute('aria-pressed', String(openCount > 0));
    fileToggle.replaceChildren(icon('comment'), el('span', {}, String(items.length)));
    setLabel(fileToggle, labels.file(openCount, items.length));
    const decorated = new Map();
    for (const [line, threads] of Map.groupBy(items, thread => thread.range.end)) {
      const opened = threads.filter(thread => state.open.has(thread.id));
      const allResolved = threads.every(thread => thread.resolved === true);
      const marker = button(threads.length > 1 ? String(threads.length) : '', allResolved ? 'check' : 'comment', () => {
        const close = opened.length === threads.length;
        for (const { id } of threads) {
          if (close) state.open.delete(id);
          else state.open.add(id);
        }
        render(line);
      }, {
        className: `comment-marker${allResolved ? ' is-resolved' : ''}`, 'aria-expanded': String(opened.length > 0),
        'data-comment-focus': `marker:${line}`, 'aria-label': labels.marker(threads.length, line), title: labels.marker(threads.length, line),
      });
      const panel = opened.length ? el('div', { class: 'comment-lane' }, ...opened.map(thread => card(thread, {
        focusKey: control => `inline:${thread.id}:${control}`,
        collapse() {
          state.open.delete(thread.id);
          render(line);
          code.root.querySelector(`[data-comment-focus="marker:${line}"]`)?.focus({ preventScroll: true });
        },
      }))) : null;
      decorated.set(line, { marker, panel });
    }
    preserveFocus(code.root, () => code.decorate(decorated, anchor));
  }

  document.addEventListener('pointerdown', event => {
    if (state.visible && !picker.contains(event.target) && !top.contains(event.target)) toggle(false, false);
  });
  return { top, fileToggle, picker, accept, render, close: () => toggle(false) };
}
