import { QUESTIONS } from './shared/questions.mjs';
import { formatReference, formatSnippet } from './shared/snippet.mjs';
import { createCode, readSource, writeClipboard } from './code.mjs';
import { createComments } from './comments.mjs';
import { basename, button, el, emptyView, icon, setLabel } from './dom.mjs';
import { createGraph } from './graph.mjs';
import { languageNames, strings } from './i18n.mjs';
import { createPreview } from './preview.mjs';
import { createChangeNav, createScope, scopeKey } from './scope.mjs';
import { createTree } from './tree.mjs';

const defaultLang = navigator.language.toLowerCase().startsWith('ja') ? 'ja' : 'en';
const defaultPrefs = { lang: null, sidebarPinned: false, sidebarWidth: 256, askMinimized: false };
const blank = phase => ({ phase, path: null, data: null, request: 0 });
const treeStart = () => ({ active: null, expanded: new Map(), query: '', listing: 'changed' });
const emptyHistory = () => ({ entries: [], cursor: -1 });
const sameRange = (a, b) => a?.path === b?.path && a?.start === b?.start && a?.end === b?.end;
const sameJump = (a, b) => a?.path === b.path && a.fragment === b.fragment && a.at === b.at && sameRange(a.range, b.range);
const widthBound = (width, pinned = state.prefs.sidebarPinned) =>
  Math.max(156, Math.min(440, window.innerWidth - (pinned ? 244 : 68), Math.round(width)));
const editable = target => target instanceof Element && target.closest('input, textarea, [contenteditable="true"]');

let state = {
  workspace: { phase: 'loading', data: null, request: 0, pendingFocus: null, picker: 'closed' },
  file: blank('empty'), selection: null, anchor: null, tab: 'code', graph: blank('empty'),
  lang: defaultLang, prefs: defaultPrefs, history: emptyHistory(), tree: treeStart(), overlay: 'closed',
  ask: { phase: 'idle', payload: null }, copy: { phase: 'idle', selection: null },
};
const get = () => ({ ...state, t: strings[state.lang] });
function update(patch) {
  state = { ...state, ...patch };
}

async function api(resource, body) {
  const response = await fetch(`api/${resource}`, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Object.assign(new Error(String(response.status)), { code: body?.error?.code });
  }
  return response.json();
}

const app = document.querySelector('#app');
const logo = el('img', { src: './logo.svg', alt: '' });
const brandName = el('strong');
const brand = el('div', { class: 'brand' }, logo, brandName);
const workspaceName = el('span', { class: 'workspace-name' });
const workspaceButton = button('', 'folder', toggleWorkspace, {
  className: 'workspace-button', id: 'workspace-button', 'aria-controls': 'workspace-picker', 'aria-expanded': 'false',
});
workspaceButton.append(workspaceName, icon('down'));
const locale = el('select', { class: 'language-switch', id: 'language-switch' },
  ...Object.entries(languageNames).map(([value, name]) => el('option', { value, lang: value }, name)));
const language = el('label', { class: 'language' }, icon('globe'), locale);
const topbar = el('header', { class: 'topbar' }, brand, el('div', { class: 'header-actions' }, workspaceButton, language));
const folderLabel = el('label', { for: 'workspace-path' });
const folderPath = el('input', { id: 'workspace-path', autocomplete: 'off', spellcheck: 'false', required: true });
const folderMessage = el('div', { class: 'workspace-message', role: 'status' });
const folderSubmit = el('button', { type: 'submit', class: 'primary' });
const folderCancel = button('', null, () => toggleWorkspace(false));
const picker = el('form', { class: 'workspace-picker', id: 'workspace-picker', hidden: true },
  folderLabel, folderPath, folderMessage, el('div', { class: 'picker-actions' }, folderCancel, folderSubmit));

const railToggle = button('', 'panel', () => toggleSidebar(), {
  iconOnly: true, className: 'icon-button rail-toggle', id: 'files-toggle', 'aria-controls': 'sidebar',
});
const rail = el('div', { class: 'rail' }, railToggle);
const sidebarTitle = el('h2');
const closeSidebar = button('', 'panel', () => toggleSidebar(false, true), { iconOnly: true, className: 'icon-button' });
const pin = button('', 'pin', () => {
  const sidebarPinned = !state.prefs.sidebarPinned;
  savePrefs({ sidebarPinned });
  if (!sidebarPinned) railToggle.focus();
}, {
  iconOnly: true, className: 'icon-button pin', id: 'sidebar-pin',
});
const tree = createTree({ get, update, choosing: () => scope.choosing(), open: path => {
  if (!state.prefs.sidebarPinned && state.overlay !== 'closed') setOverlay('closed');
  if (state.tree.query) {
    update({ tree: { ...state.tree, query: '' } });
    tree.clear();
    tree.render({ rebuildRows: true });
  }
  openFile(path, null, { focusTab: true });
} });
const scope = createScope({ get, tree, api, change: setScope, setListing(listing) {
  update({ tree: { ...state.tree, listing } });
  tree.render({ reveal: true });
}, resetFilter() {
  tree.clear();
  update({ tree: { ...state.tree, query: '', active: null } });
  tree.render({ rebuildRows: true, reveal: true });
}, showSidebar: () => toggleSidebar(true, true) });
workspaceButton.after(scope.chip);
const sidebar = el('aside', { class: 'sidebar', id: 'sidebar' },
  el('div', { class: 'sidebar-head' }, sidebarTitle, el('div', {}, closeSidebar, pin)),
  scope.control, scope.summary, tree.filter, scope.status, scope.list, tree.tree, tree.note);
const grip = el('div', { class: 'resize-grip', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical' });
const navigatorPane = el('div', { class: 'navigator' }, rail, sidebar, grip);
const backdrop = el('div', { class: 'backdrop', hidden: true });
backdrop.addEventListener('click', () => toggleSidebar(false, true));

const historyBack = button('', 'back', () => moveHistory(-1), { iconOnly: true, className: 'icon-button', id: 'history-back' });
const historyForward = button('', 'forward', () => moveHistory(1), { iconOnly: true, className: 'icon-button', id: 'history-forward' });
const breadcrumb = el('nav', { class: 'breadcrumb' });
const fileStats = el('span', { class: 'file-stats' });
const changeNav = createChangeNav({ get, jump: (...args) => code.jump(...args) });
const toolbarMeta = el('div', { class: 'file-meta' }, fileStats, changeNav.deleted, changeNav.root);
const fileBar = el('div', { class: 'filebar' }, el('div', { class: 'history' }, historyBack, historyForward), breadcrumb);
const tabs = Object.fromEntries(['preview', 'code', 'graph'].map(key => [key, button('', key, () => setTab(key), {
  role: 'tab', id: `tab-${key}`, 'aria-controls': `panel-${key}`,
})]));
const tablist = el('div', { class: 'tabs', role: 'tablist' }, ...Object.values(tabs));
const tabbar = el('div', { class: 'tabbar' }, tablist, toolbarMeta);

const reference = el('code', { class: 'selection-ref' });
const copy = button('', 'copy', copySelection, { className: 'copy-button', id: 'copy-selection' });
const copyWord = el('span');
copy.append(copyWord);
const minimizeAsk = button('', 'minimize', () => setAskMinimized(true), {
  iconOnly: true, className: 'icon-button ask-window-button', 'aria-controls': 'selection-toolbar', 'aria-expanded': 'true',
});
const closeAsk = button('', 'close', () => {
  const line = state.selection.start;
  clearSelection();
  code.focusLine(line);
}, { iconOnly: true, className: 'icon-button ask-window-button' });
const collapsedReference = el('code', { class: 'restore-ref' });
const collapsedError = el('span', { class: 'collapsed-error', hidden: true });
const restoreAsk = button('', null, () => setAskMinimized(false), {
  className: 'restore-ask', hidden: true, 'aria-controls': 'selection-toolbar', 'aria-expanded': 'false',
});
restoreAsk.append(collapsedReference, collapsedError, icon('expand'));
const presetButtons = QUESTIONS.map(({ id }) => button('', null, () => ask({ kind: 'preset', id }), {
  className: 'preset', 'data-preset': id,
}));
const free = el('input', { id: 'free-question', autocomplete: 'off' });
const send = button('', 'send', sendFree, { iconOnly: true, className: 'icon-button send-button' });
const actionMessage = el('span', { class: 'action-message', role: 'status' });
const retryAsk = button('', null, () => submitAsk(state.ask.payload), { className: 'retry-ask', hidden: true });
const actionStatus = el('div', { class: 'action-status', hidden: true }, actionMessage, retryAsk);
const selectionToolbar = el('section', { class: 'selection-toolbar', id: 'selection-toolbar', hidden: true },
  el('div', { class: 'selection-head' }, el('div', { class: 'selection-caption' }, icon('lines'), reference),
    copy, minimizeAsk, closeAsk),
  el('div', { class: 'presets' }, ...presetButtons),
  el('div', { class: 'free-row' }, free, send), actionStatus);
const code = createCode({ get, toolbar: selectionToolbar, restoreAsk, select: setSelection, follow: followLink });
const comments = createComments({ get, api, code, openFile,
  canWrite: () => !scopeWriting && state.workspace.picker !== 'saving' });
scope.chip.after(comments.top);
toolbarMeta.prepend(comments.fileToggle);
const preview = createPreview(openFile);
const codePanel = el('div', { class: 'tabpanel', role: 'tabpanel', id: 'panel-code', 'aria-labelledby': 'tab-code' });
const graphPanel = el('div', { class: 'tabpanel', role: 'tabpanel', id: 'panel-graph', 'aria-labelledby': 'tab-graph', hidden: true });
const reader = el('main', { class: 'reader' }, fileBar, tabbar, preview.panel, codePanel, graphPanel);
const prefsNote = el('div', { class: 'prefs-note', role: 'status', hidden: true });
const layout = el('div', { class: 'layout' }, navigatorPane, backdrop, reader);
app.append(topbar, picker, comments.picker, layout, prefsNote);

function renderLabels() {
  const { lang, t } = get();
  document.documentElement.lang = lang;
  document.title = brandName.textContent = t.app;
  setLabel(workspaceButton, t.changeWorkspace);
  locale.value = lang;
  locale.setAttribute('aria-label', t.language);
  sidebarTitle.textContent = t.files;
  setLabel(railToggle, t.toggleFiles);
  setLabel(closeSidebar, t.toggleFiles);
  grip.setAttribute('aria-label', t.resize);
  breadcrumb.setAttribute('aria-label', t.path);
  tablist.setAttribute('aria-label', t.view);
  setLabel(historyBack, t.back);
  setLabel(historyForward, t.forward);
  for (const key of Object.keys(tabs)) tabs[key].replaceChildren(icon(key), document.createTextNode(t[key]));
  copyWord.textContent = t.copy;
  setLabel(copy, t.copy);
  setLabel(minimizeAsk, t.minimizeAsk);
  setLabel(closeAsk, t.closeAsk);
  collapsedError.textContent = t.askNotSent;
  selectionToolbar.setAttribute('aria-label', t.selectionActions);
  free.placeholder = t.freeQuestion;
  free.setAttribute('aria-label', t.freeQuestion);
  setLabel(send, t.send);
  retryAsk.textContent = t.retry;
  code.translate();
}

function renderWorkspace() {
  const { workspace, t } = get();
  workspaceName.textContent = workspace.data?.name || t.workspace;
  workspaceButton.title = workspace.data?.root || t.changeWorkspace;
  const visible = workspace.picker !== 'closed';
  picker.hidden = !visible;
  workspaceButton.setAttribute('aria-expanded', String(visible));
  folderLabel.textContent = t.folderPath;
  folderSubmit.textContent = workspace.picker === 'saving' ? t.opening : t.open;
  folderSubmit.disabled = folderPath.disabled = folderCancel.disabled = workspace.picker === 'saving';
  folderCancel.textContent = t.cancel;
  folderMessage.textContent = workspace.picker === 'error' ? t.workspaceFailed : '';
}

function toggleWorkspace(force) {
  const workspace = state.workspace;
  if (workspace.picker === 'saving') return;
  const open = typeof force === 'boolean' ? force : workspace.picker === 'closed';
  if (open && workspace.picker === 'closed') folderPath.value = workspace.data?.root || '';
  update({ workspace: { ...workspace, picker: open ? 'open' : 'closed' } });
  renderWorkspace();
  if (open) {
    folderPath.focus();
    folderPath.select();
  } else if (picker.contains(document.activeElement)) workspaceButton.focus();
}

function renderSidebar() {
  const { overlay, prefs, t } = get();
  const pinned = prefs.sidebarPinned;
  const visible = pinned || overlay !== 'closed';
  layout.dataset.sidebar = pinned ? 'pinned' : visible ? 'overlay' : 'closed';
  layout.style.setProperty('--sidebar-width', `${widthBound(prefs.sidebarWidth)}px`);
  sidebar.inert = !visible;
  sidebar.setAttribute('aria-hidden', String(!visible));
  railToggle.setAttribute('aria-expanded', String(visible));
  backdrop.hidden = pinned || overlay !== 'open';
  reader.inert = !backdrop.hidden;
  closeSidebar.hidden = pinned;
  grip.hidden = !pinned;
  grip.setAttribute('aria-valuenow', widthBound(prefs.sidebarWidth));
  grip.setAttribute('aria-valuemin', '156');
  grip.setAttribute('aria-valuemax', widthBound(440));
  pin.setAttribute('aria-pressed', String(pinned));
  setLabel(pin, pinned ? t.unpin : t.pin);
}

function setOverlay(overlay) {
  if (state.overlay === overlay) return;
  update({ overlay });
  renderSidebar();
}

function toggleSidebar(force, focus = false) {
  if (state.prefs.sidebarPinned) {
    if (focus) tree.input.focus();
    else savePrefs({ sidebarPinned: false });
    return;
  }
  const show = typeof force === 'boolean' ? force : state.overlay !== 'open';
  setOverlay(show ? 'open' : 'closed');
  if (focus) (show ? tree.input : railToggle).focus();
}

function renderNavigation() {
  const { file, history, t } = get();
  historyBack.disabled = history.cursor <= 0;
  historyForward.disabled = history.cursor >= history.entries.length - 1;
  if (!file.path) {
    breadcrumb.removeAttribute('title');
    breadcrumb.replaceChildren(el('span', { class: 'crumb-empty' }, t.noPath));
  } else {
    const parts = file.path.split('/');
    const parent = parts.slice(0, -1).join(' / ');
    breadcrumb.title = file.path;
    breadcrumb.replaceChildren(el('strong', {}, parts.at(-1)));
    if (parent) breadcrumb.prepend(el('span', { class: 'crumb-parent' }, parent),
      el('span', { class: 'crumb-divider', 'aria-hidden': 'true' }, '/'));
  }
  fileStats.textContent = file.phase === 'ready' && file.data.kind === 'code'
    ? `${file.data.languageLabel || t.plain} · ${t.lineCount(file.data.lines.length)}` : '';
}

function renderTabs() {
  tabs.preview.hidden = state.file.data?.preview == null;
  for (const [key, node] of Object.entries(tabs)) {
    node.setAttribute('aria-selected', String(key === state.tab));
    node.tabIndex = key === state.tab ? 0 : -1;
  }
  codePanel.hidden = state.tab !== 'code';
  graphPanel.hidden = state.tab !== 'graph';
  preview.panel.hidden = state.tab !== 'preview';
  changeNav.render();
}

function introductoryView() {
  const { t, workspace } = get();
  if (workspace.phase === 'loading') return emptyView(t.loading, '', { brand: true });
  if (workspace.phase === 'error') return emptyView(t.loadFailed, '', { brand: true, actions: [
    button(t.retry, null, () => refreshWorkspace(), { className: 'primary' }),
  ] });
  const changes = workspace.data?.view?.changes;
  if (changes && !changes.length) {
    return emptyView(t.scope.noChanges, '', { actions: [
      button(t.scope.label, 'panel', () => toggleSidebar(true, true), { className: 'primary' }),
    ] });
  }
  if (!workspace.data?.files.length) return emptyView(t.workspaceEmpty, t.workspaceEmptyBody, { brand: true, actions: [
    button(t.changeWorkspace, 'folder', () => toggleWorkspace(true), { className: 'primary' }),
  ] });
  const tips = el('div', { class: 'empty-tips' },
    button(t.tipFile, 'search', () => toggleSidebar(true, true), { className: 'tip-search' }),
    el('div', {}, icon('lines'), t.tipSelect),
    el('div', {}, icon('code'), t.tipDefinition),
    el('div', {}, icon('graph'), t.tipGraph));
  const readme = path => /^readme(?:\..+)?$/i.test(path);
  const suggested = changes?.find(({ path }) => readme(path))?.path ?? changes?.[0]?.path ?? workspace.data.files.find(readme);
  const quick = suggested && button(suggested, 'file', () => openFile(suggested), { className: 'suggested-file' });
  return emptyView(t.emptyTitle, t.emptyBody, { brand: true, actions: [tips, quick] });
}

let renderedFile;
function renderCode() {
  const { file, t } = get();
  const view = file.data;
  if (file.phase === 'ready' && view.kind === 'code' && view.lines.length) {
    if (renderedFile !== view) {
      code.mount(view);
      renderedFile = view;
    }
    if (codePanel.firstChild !== code.root) codePanel.replaceChildren(code.root);
    comments.render();
    code.schedule();
    return;
  }
  comments.render();
  if (file.phase === 'loading') codePanel.replaceChildren(emptyView(t.loading, '', { glyph: 'code' }));
  else if (file.phase === 'error') codePanel.replaceChildren(emptyView(t.loadFailed, '', { actions: [
    button(t.retry, null, () => openFile(file.path, file.jump, { record: false, fragment: file.fragment, at: file.at }), { className: 'primary' }),
  ] }));
  else if (!view) codePanel.replaceChildren(introductoryView());
  else if (view.kind === 'binary') codePanel.replaceChildren(emptyView(t.binary, t.binaryBody));
  else if (view.kind === 'too-large') codePanel.replaceChildren(emptyView(t.tooLarge, t.tooLargeBody));
  else codePanel.replaceChildren(emptyView(t.emptyFile));
}

let graphView;
function renderGraph() {
  const { file, graph, selection, t } = get();
  const scroll = graphView?.root.querySelector('.graph-scroll');
  const position = scroll && graphView.root.dataset.path === file.path ? [scroll.scrollLeft, scroll.scrollTop] : null;
  graphView?.destroy();
  graphView = null;
  const { data } = graph;
  if (file.phase === 'empty') graphPanel.replaceChildren(introductoryView());
  else if (file.phase === 'error' || graph.phase === 'error') graphPanel.replaceChildren(emptyView(t.loadFailed, '', { glyph: 'graph',
    actions: [button(t.retry, null, () => file.phase === 'error' ? openFile(file.path, file.jump, { record: false }) : loadGraph(),
      { className: 'primary' })] }));
  else if (file.phase === 'loading' || graph.phase === 'loading') graphPanel.replaceChildren(
    emptyView(t.loadingGraph, t.loadingGraphBody, { glyph: 'graph' }));
  else if (file.data?.kind !== 'code' || !file.data.hasCallGraph || data?.kind === 'unsupported') graphPanel.replaceChildren(
    emptyView(t.unsupported, t.unsupportedBody, { glyph: 'graph' }));
  else if (data?.kind === 'graph') {
    if (!data.center.functions.length) graphPanel.replaceChildren(emptyView(t.noFunctions, t.noFunctionsBody, { glyph: 'graph' }));
    else {
      graphView = createGraph(data, t, (path, line) => openFile(path, line ? { start: line, end: line } : null, { flash: true }),
        selection, position);
      graphView.root.dataset.path = file.path;
      graphPanel.replaceChildren(graphView.root);
    }
  }
}

function renderSelection() {
  const { selection, ask: request, copy: clip, tab, prefs, t } = get();
  const visible = Boolean(selection) && tab === 'code';
  selectionToolbar.hidden = !visible || prefs.askMinimized;
  restoreAsk.hidden = !visible || !prefs.askMinimized;
  if (!visible) return;
  const full = formatReference(selection);
  reference.title = full;
  reference.textContent = collapsedReference.textContent = formatReference({ ...selection, path: basename(selection.path) });
  const sending = request.phase === 'sending';
  presetButtons.forEach((node, i) => {
    node.textContent = QUESTIONS[i].label[state.lang];
    node.disabled = sending;
  });
  send.disabled = sending || !free.value.trim();
  const relevant = sameRange(request.payload?.selection, selection);
  const failed = relevant && request.phase === 'error';
  const askStatus = sending ? t.sending : relevant && request.phase === 'sent' ? t.sent : failed ? t.sendFailed : '';
  collapsedError.hidden = !failed;
  setLabel(restoreAsk, `${t.restoreAsk}: ${full}${failed ? ` · ${t.sendFailed}` : ''}`);
  const copyStatus = sameRange(clip.selection, selection) && clip.phase === 'copied' ? t.copied :
    sameRange(clip.selection, selection) && clip.phase === 'error' ? t.copyFailed : '';
  actionStatus.hidden = !(askStatus || copyStatus);
  actionMessage.textContent = [askStatus, copyStatus].filter(Boolean).join(' · ');
  retryAsk.hidden = !failed;
  code.schedule();
}

function renderAll() {
  renderLabels();
  renderWorkspace();
  renderSidebar();
  tree.render({ reveal: true });
  scope.render();
  renderNavigation();
  renderTabs();
  if (!state.file.data) preview.render(null, false);
  renderCode();
  if (state.tab === 'graph') renderGraph();
  renderSelection();
}

function setTab(tab) {
  if (tab === state.tab) return;
  window.getSelection()?.removeAllRanges();
  update({ tab });
  renderTabs();
  comments.render();
  renderSelection();
  if (tab === 'graph') {
    if (state.graph.phase === 'empty' && state.file.data?.hasCallGraph) loadGraph();
    else renderGraph();
  } else if (tab === 'code') {
    code.schedule();
  }
}

function moveHistory(delta) {
  const history = state.history;
  const next = history.cursor + delta;
  const entry = history.entries[next];
  if (!entry) return;
  update({ history: { ...history, cursor: next } });
  openFile(entry.path, entry.range, { record: false, flash: Boolean(entry.range || entry.at), fragment: entry.fragment, at: entry.at });
}

function followLink({ line, target }) {
  const { entries, cursor } = state.history;
  const departure = { path: state.file.path, range: null, at: line };
  update({ history: { entries: [...entries.slice(0, cursor), departure], cursor: Math.max(0, cursor) } });
  openFile(target.path, null, { at: target.line, flash: true });
}

function selectRange(range, path, lineCount) {
  if (!range || !Number.isInteger(range.start) || !Number.isInteger(range.end) || !lineCount) return null;
  const start = Math.max(1, Math.min(range.start, lineCount));
  const end = Math.max(start, Math.min(range.end, lineCount));
  return { path, start, end };
}

async function openFile(path, range = null, { record = true, flash = false, refresh = false, fragment, at, focusTab = false } = {}) {
  const old = state.file;
  const request = old.request + 1;
  if (!refresh) window.getSelection()?.removeAllRanges();
  if (record) {
    const { entries, cursor } = state.history;
    const entry = { path, range, fragment, at };
    if (!sameJump(entries[cursor], entry)) {
      const next = [...entries.slice(0, cursor + 1), entry];
      update({ history: { entries: next, cursor: next.length - 1 } });
    }
  }
  const existing = old.path === path && old.phase === 'ready' ? old.data : null;
  const needsFetch = refresh || !existing;
  const desired = refresh ? (existing ? state.selection : old.jump) : range;
  if (refresh) ({ fragment, at } = old);
  if (!refresh && (focusTab || state.tab !== 'code')) {
    update({ tab: 'code' });
    tabs.code.focus({ preventScroll: true });
    focusTab = true;
  }
  if (needsFetch) {
    update({
      file: { phase: refresh && existing ? 'ready' : 'loading', data: refresh ? existing : null, path, request, jump: desired, fragment, at },
      graph: { ...blank('empty'), request: state.graph.request + 1 },
    });
    if (!refresh) setSelection(null);
    else if (state.tab === 'graph') renderGraph();
  }
  tree.render({ reveal: !refresh });
  renderNavigation();
  renderTabs();
  renderCode();
  try {
    const view = needsFetch ? await api(`file?${new URLSearchParams({ path })}`) : existing;
    if (state.file.path !== path || (needsFetch && state.file.request !== request)) return;
    const top = refresh ? code.scroll.scrollTop : 0;
    const left = refresh ? code.scroll.scrollLeft : 0;
    const previewTop = refresh ? preview.panel.scrollTop : 0;
    let tab = state.tab;
    if (view.preview == null && tab === 'preview') tab = 'code';
    else if (!existing || !refresh) {
      if (desired || at) tab = 'code';
      else if (view.preview != null && tab === 'code' && !view.marks?.length && !view.deleted) tab = 'preview';
    }
    update({ file: { phase: 'ready', path, data: view, request: needsFetch ? request : old.request, jump: desired, fragment, at }, tab });
    renderNavigation();
    renderTabs();
    renderCode();
    preview.render(view, refresh);
    const selection = refresh && existing ? state.selection : desired;
    setSelection(selectRange(selection, path, view.kind === 'code' ? view.lines.length : 0), selection?.start);
    if (focusTab && document.activeElement === tabs.code) tabs[tab].focus({ preventScroll: true });
    if (refresh && existing) {
      code.scroll.scrollTop = top;
      code.scroll.scrollLeft = left;
      preview.panel.scrollTop = previewTop;
    } else if (state.selection) code.jump(state.selection.start, flash);
    else if (at) code.land(at, flash);
    else if (fragment && tab === 'preview') preview.jump(fragment);
    else if (tab === 'code' && view.marks?.length) {
      code.scroll.scrollTop = 0;
      changeNav.first();
    }
    if (needsFetch && view.kind === 'code' && view.hasCallGraph) loadLinks(view);
    if (state.tab === 'graph') {
      if (view.kind === 'code' && view.hasCallGraph) loadGraph();
      else renderGraph();
    }
  } catch {
    if (state.file.request !== request || state.file.path !== path) return;
    update({ file: { phase: 'error', path, data: null, request, jump: desired, fragment, at },
      tab: state.tab === 'preview' ? 'code' : state.tab });
    setSelection(null);
    renderTabs();
    renderCode();
    renderNavigation();
    if (state.tab === 'graph') renderGraph();
  }
}

async function loadLinks(view) {
  const links = await api(`links?${new URLSearchParams({ path: view.path })}`).catch(() => []);
  if (state.file.data === view) code.link(links);
}

async function loadGraph() {
  const { path } = state.file;
  const request = state.graph.request + 1;
  update({ graph: { phase: 'loading', path, request, data: null } });
  renderGraph();
  try {
    const data = await api(`callgraph?${new URLSearchParams({ path })}`);
    if (state.graph.request !== request || state.file.path !== path) return;
    update({ graph: { phase: 'ready', path, data, request } });
  } catch {
    if (state.graph.request !== request || state.file.path !== path) return;
    update({ graph: { phase: 'error', path, data: null, request } });
  }
  if (state.tab === 'graph') renderGraph();
}

let selectionTimer;
let selectionWrites = Promise.resolve();
function setSelection(range, anchor = range?.start ?? null) {
  const selection = range && { path: state.file.path, start: range.start, end: range.end };
  if (sameRange(selection, state.selection)) {
    update({ anchor });
  } else {
    update({ selection, anchor, copy: { phase: 'idle', selection: null } });
    clearTimeout(selectionTimer);
    const key = scopeKey(state.workspace.data);
    selectionTimer = setTimeout(() => {
      selectionWrites = selectionWrites.then(() => {
        if (!scopeWriting && key === scopeKey(state.workspace.data)) return api('selection', { selection });
      }).catch(() => {});
    }, 140);
  }
  code.paint();
  renderSelection();
}

function clearSelection() {
  window.getSelection()?.removeAllRanges();
  setSelection(null);
}

function openFocus(focus) {
  openFile(focus.path, 'start' in focus ? focus : null);
}

function acceptWorkspace(data) {
  const previous = state.workspace.data;
  const switched = previous && data.root !== previous.root;
  const scopeChanged = Boolean(previous && scopeKey(data) !== scopeKey(previous));
  const carry = scopeChanged && !switched && (data.view.changes
    ? data.view.changes.some(({ path }) => path === state.file.path) : data.files.includes(state.file.path)) ? state.file.path : null;
  const focus = state.workspace.pendingFocus || ((!previous || scopeChanged) && data.focus);
  update({ workspace: { ...state.workspace, phase: 'ready', data, pendingFocus: null, picker: 'closed' } });
  if (scopeChanged) {
    clearTimeout(selectionTimer);
    window.getSelection()?.removeAllRanges();
    update({ file: { ...blank('empty'), request: state.file.request + 1 }, tab: 'code',
      graph: { ...blank('empty'), request: state.graph.request + 1 }, history: emptyHistory(), tree: treeStart(),
      ask: { phase: 'idle', payload: null } });
    tree.clear();
    setSelection(null);
    if (!scopeWriting) scope.close();
  }
  comments.accept(data);
  renderAll();
  if (focus) openFocus(focus);
  else if (carry) openFile(carry, null, { record: false });
  else if (!scopeChanged && state.file.path && data.view?.kind === 'all') openFile(state.file.path, null, { record: false, refresh: true });
}

let scopeWriting = false, scopeEventPending = false, workspaceRefreshing = false;
async function setScope(scope) {
  if (state.workspace.picker === 'saving') throw new Error('Workspace is changing');
  scopeWriting = true;
  workspaceRefreshing = false;
  const request = state.workspace.request + 1;
  update({ workspace: { ...state.workspace, request } });
  clearTimeout(selectionTimer);
  try {
    await selectionWrites;
    if (state.workspace.request !== request) return;
    const data = await api('scope', scope);
    if (state.workspace.request === request) acceptWorkspace(data);
  } finally {
    scopeWriting = false;
    if (scopeEventPending) {
      scopeEventPending = false;
      refreshWorkspace();
    }
  }
}

async function refreshWorkspace(root) {
  if (state.workspace.picker === 'saving') return;
  workspaceRefreshing = true;
  const request = state.workspace.request + 1;
  const isPost = typeof root === 'string';
  update({ workspace: { ...state.workspace, request, picker: isPost ? 'saving' : state.workspace.picker,
    phase: state.workspace.data ? state.workspace.phase : 'loading' } });
  renderWorkspace();
  try {
    const data = await api('workspace', isPost ? { root } : undefined);
    if (state.workspace.request !== request) return;
    acceptWorkspace(data);
    if (isPost) workspaceButton.focus();
  } catch {
    if (state.workspace.request !== request) return;
    update({ workspace: { ...state.workspace, picker: isPost ? 'error' : state.workspace.picker,
      phase: state.workspace.data ? 'ready' : 'error' } });
    renderWorkspace();
    if (isPost) folderPath.focus();
    if (state.file.phase === 'empty') renderCode();
    if (state.tab === 'graph' && state.file.phase === 'empty') renderGraph();
  } finally {
    if (state.workspace.request === request) workspaceRefreshing = false;
  }
}

let prefVersion = 0;
let prefWrites = Promise.resolve();
function savePrefs(change) {
  const prev = state.prefs;
  const next = { ...prev, ...change };
  const version = ++prefVersion;
  const lang = next.lang || defaultLang;
  update({ prefs: next, lang, overlay: change.sidebarPinned === undefined ? state.overlay : 'closed' });
  if (lang !== document.documentElement.lang) renderAll();
  else renderSidebar();
  prefsNote.hidden = true;
  prefWrites = prefWrites.catch(() => {}).then(async () => {
    try {
      await api('prefs', change);
    } catch {
      if (version !== prefVersion) return;
      prefsNote.textContent = get().t.prefsFailed;
      prefsNote.hidden = false;
    }
  });
}

function setAskMinimized(askMinimized) {
  savePrefs({ askMinimized });
  renderSelection();
  (askMinimized ? restoreAsk : minimizeAsk).focus({ preventScroll: true });
}

async function copySelection() {
  const { file, selection } = state;
  if (!selection || file.data?.kind !== 'code' || state.tab !== 'code') return;
  try {
    await writeClipboard(formatSnippet(selection, readSource(file.data, selection), file.data.language));
    if (sameRange(selection, state.selection)) update({ copy: { phase: 'copied', selection } });
  } catch {
    if (sameRange(selection, state.selection)) update({ copy: { phase: 'error', selection } });
  }
  renderSelection();
}

function ask(question) {
  if (state.selection) submitAsk({ selection: state.selection, question, lang: state.lang });
}

async function submitAsk(payload) {
  if (!payload || state.ask.phase === 'sending') return;
  update({ ask: { phase: 'sending', payload }, copy: { phase: 'idle', selection: null } });
  renderSelection();
  try {
    await api('ask', payload);
    if (state.ask.payload !== payload) return;
    update({ ask: { phase: 'sent', payload } });
    if (payload.question.kind === 'free' && free.value.trim() === payload.question.text) free.value = '';
  } catch {
    if (state.ask.payload !== payload) return;
    update({ ask: { phase: 'error', payload } });
  }
  renderSelection();
}
function sendFree() {
  const text = free.value.trim();
  if (text) ask({ kind: 'free', text });
}
free.addEventListener('input', renderSelection);
free.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  sendFree();
});

tablist.addEventListener('keydown', event => {
  const visible = Object.keys(tabs).filter(key => !tabs[key].hidden);
  const index = visible.indexOf(state.tab);
  const delta = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
  const next = event.key === 'Home' ? visible[0] : event.key === 'End' ? visible.at(-1) :
    delta ? visible[(index + delta + visible.length) % visible.length] : null;
  if (!next) return;
  event.preventDefault();
  setTab(next);
  tabs[next].focus();
});
locale.addEventListener('change', () => savePrefs({ lang: locale.value }));
folderPath.addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.isComposing || event.keyCode === 229)) event.preventDefault();
});
picker.addEventListener('submit', event => {
  event.preventDefault();
  const root = folderPath.value.trim();
  if (root) refreshWorkspace(root);
});
railToggle.addEventListener('pointerenter', event => {
  if (event.pointerType === 'mouse' && !state.prefs.sidebarPinned && state.overlay === 'closed') setOverlay('hover');
});
navigatorPane.addEventListener('pointerleave', () => {
  if (state.overlay === 'hover') setOverlay('closed');
});
navigatorPane.addEventListener('focusin', () => {
  if (state.overlay === 'hover' && sidebar.contains(document.activeElement)) setOverlay('open');
});

grip.addEventListener('pointerdown', event => {
  if (event.button === 0) grip.setPointerCapture(event.pointerId);
});
grip.addEventListener('pointermove', event => {
  if (!grip.hasPointerCapture(event.pointerId)) return;
  update({ prefs: { ...state.prefs, sidebarWidth: widthBound(event.clientX - layout.getBoundingClientRect().left) } });
  renderSidebar();
});
grip.addEventListener('pointerup', event => {
  if (grip.hasPointerCapture(event.pointerId)) savePrefs({ sidebarWidth: state.prefs.sidebarWidth });
});
grip.addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  savePrefs({ sidebarWidth: widthBound(widthBound(state.prefs.sidebarWidth) + (event.key === 'ArrowLeft' ? -16 : 16)) });
});
window.addEventListener('resize', renderSidebar);

document.addEventListener('pointerdown', event => {
  if (!picker.hidden && !picker.contains(event.target) && !workspaceButton.contains(event.target)) toggleWorkspace(false);
  if (state.overlay === 'hover' && !navigatorPane.contains(event.target)) setOverlay('closed');
});
document.addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229) return;
  const key = event.key.toLowerCase();
  if (key === 'escape') {
    if (event.target.closest?.('.comment-card textarea')) return;
    if (comments.close()) {
      event.preventDefault();
      return;
    }
    if (!picker.hidden && state.workspace.picker !== 'saving') toggleWorkspace(false);
    else if (state.overlay !== 'closed') toggleSidebar(false, true);
    else if (state.selection && state.tab === 'code') clearSelection();
    else return;
    event.preventDefault();
  } else if ((event.ctrlKey || event.metaKey) && !event.altKey && ['b', 'p'].includes(key)) {
    event.preventDefault();
    if (key === 'p') {
      toggleSidebar(true, true);
      tree.input.select();
    } else if (state.prefs.sidebarPinned) {
      tree.input.focus();
    } else if (state.overlay === 'open') toggleSidebar(false, true);
    else toggleSidebar(true, true);
  } else if (event.altKey && !event.ctrlKey && ['arrowup', 'arrowdown'].includes(key) && !editable(event.target)) {
    if (changeNav.move(key === 'arrowup' ? -1 : 1)) event.preventDefault();
  } else if (event.altKey && !event.ctrlKey && ['arrowleft', 'arrowright'].includes(key) && !editable(event.target)) {
    event.preventDefault();
    moveHistory(key === 'arrowleft' ? -1 : 1);
  } else if ((event.ctrlKey || event.metaKey) && key === 'c' && !editable(event.target) &&
    state.tab === 'code' && state.selection && window.getSelection().isCollapsed) {
    event.preventDefault();
    copySelection();
  }
});
document.addEventListener('copy', event => {
  const { selection, file, tab } = state;
  if (!event.clipboardData || editable(event.target) || !selection || tab !== 'code' || file.data?.kind !== 'code' ||
    !window.getSelection().isCollapsed) return;
  event.preventDefault();
  event.clipboardData.setData('text/plain', formatSnippet(selection, readSource(file.data, selection), file.data.language));
  update({ copy: { phase: 'copied', selection } });
  renderSelection();
});

function applyTheme() {
  const host = document.documentElement.getAttribute('data-color-mode') || document.body.getAttribute('data-color-mode');
  document.documentElement.style.colorScheme = /^(light|dark)$/.test(host) ? host : '';
}
const theme = new MutationObserver(applyTheme);
for (const node of [document.documentElement, document.body]) theme.observe(node, { attributes: true, attributeFilter: ['data-color-mode'] });
applyTheme();
renderAll();
api('prefs').then(prefs => {
  if (prefVersion) return;
  update({ prefs: { ...defaultPrefs, ...prefs }, lang: prefs.lang || defaultLang });
  renderAll();
}).catch(() => {});
refreshWorkspace();
const source = new EventSource('events');
function onEvent(event) {
  let data;
  try { data = JSON.parse(event.data); } catch { return; }
  if (data.type === 'focus') {
    const selection = data.selection;
    if (scopeWriting || workspaceRefreshing || state.workspace.phase === 'loading' || state.workspace.picker === 'saving') {
      update({ workspace: { ...state.workspace, pendingFocus: selection } });
    } else openFocus(selection);
  } else if (data.type === 'workspace-changed') {
    if (scopeWriting) scopeEventPending = true;
    else refreshWorkspace();
  }
}
source.addEventListener('message', onEvent);
source.addEventListener('focus', onEvent);
source.addEventListener('workspace-changed', onEvent);
