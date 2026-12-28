import { watch } from 'node:fs';
import { extname } from 'node:path';
import { SymbolIndex } from './callgraph.mjs';
import { createHighlighter } from './highlight.mjs';
import { languageFor } from './languages.mjs';
import { buildPrompt } from './ask.mjs';
import { fileCap, ignoredWatchPath, listWorkspace, ReaderError, workspaceRoot } from './workspace.mjs';
import { diskSource } from './source.mjs';
import { pullRequests } from './pulls.mjs';
import { resolveRevision, scopes } from './revision.mjs';
import { commentFailed, renderComments, scopedThreads } from './comments.mjs';

const imageTypes = new Map(Object.entries({
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.avif': 'image/avif',
}));

const badRange = () => new ReaderError('bad_request', 'Use a valid 1-based inclusive line range.');

function range(start, end) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) throw badRange();
  return { start, end };
}

async function selectionAt(reader, selection, includeLongCode = true) {
  const lines = range(selection?.start, selection?.end);
  const located = await reader.locate(selection.path);
  const file = await reader.read(located);
  if (file.kind !== 'code') throw new ReaderError('bad_request', 'Select lines in a text file under 2 MB.');
  const source = file.text.split('\n');
  if (lines.end > source.length) throw badRange();
  return { path: file.path, revision: located.revision ?? null, ...lines, language: languageFor(file.path).id,
    code: includeLongCode || lines.end - lines.start < 400 ? source.slice(lines.start - 1, lines.end).join('\n') : '' };
}

export class App {
  #state;
  #watcher;
  #timer;
  #closed = false;
  #request = 0;
  #listeners = new Set();

  constructor(send, pulls = pullRequests()) { this.send = send; this.pulls = pulls; }

  async setWorkspace(input, focusInput) {
    const request = ++this.#request;
    const root = await workspaceRoot(input);
    const workspace = await listWorkspace(root);
    const { name, isGit } = workspace;
    const state = { root, name, isGit, workspace: Promise.resolve(workspace), selection: null, view: { kind: 'all' } };
    const source = diskSource(root, () => this.#listing(state));
    const focus = focusInput ? await this.#locateFocus(source, focusInput) : null;
    if (this.#closed) throw new ReaderError('internal', 'The canvas is closed.');
    if (request !== this.#request) return this.workspace();
    this.#watcher?.close();
    clearTimeout(this.#timer);
    Object.assign(state, { source, focus, index: new SymbolIndex(source), highlight: createHighlighter() });
    this.#state = state;
    try {
      const watcher = watch(root, { recursive: true, persistent: false }, (_, filename) => {
        if (ignoredWatchPath(filename) || this.#state.view.kind !== 'all') return;
        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => {
          if (this.#watcher !== watcher || this.#state.view.kind !== 'all' || this.#closed) return;
          this.#state.workspace = null;
          this.#publish({ type: 'workspace-changed' });
        }, 180);
      });
      watcher.on('error', () => watcher.close());
      this.#watcher = watcher;
    } catch {}
    this.#publish({ type: 'workspace-changed' });
    if (focus) this.#publish({ type: 'focus', selection: focus });
    return { ...workspace, focus, view: state.view };
  }

  #requireGit(state) {
    if (!state.isGit) throw new ReaderError('not_git', 'The workspace is not a Git repository.');
  }

  async scopes(kind) {
    const state = this.#state;
    this.#requireGit(state);
    return scopes(state.root, kind, this.pulls);
  }

  async setScope(scope) {
    const request = ++this.#request;
    const current = this.#state;
    const { root, name, isGit } = current;
    const state = { root, name, isGit, focus: null, selection: null, view: { kind: 'all' } };
    let listing;
    if (scope?.kind === 'all') {
      listing = await listWorkspace(root);
      state.isGit = listing.isGit;
      state.source = diskSource(root, () => this.#listing(state));
    } else {
      this.#requireGit(current);
      Object.assign(state, await resolveRevision(root, scope ?? {}, this.pulls));
      state.changes = new Map(state.view.changes.map((change) => [change.path, change]));
      const unchanged = (await state.source.list()).filter(path => !state.changes.has(path)).sort();
      const remaining = Math.max(0, fileCap - state.changes.size);
      const files = [...state.changes.keys(), ...unchanged.slice(0, remaining)].sort();
      listing = { root, name, isGit, files, truncated: unchanged.length > remaining || files.length > fileCap };
    }
    if (this.#closed) throw new ReaderError('internal', 'The canvas is closed.');
    if (request !== this.#request) return this.workspace();
    Object.assign(state, { workspace: Promise.resolve(listing), index: new SymbolIndex(state.source), highlight: createHighlighter() });
    this.#state = state;
    this.#publish({ type: 'workspace-changed' });
    return { ...listing, focus: null, view: state.view };
  }

  #listing(state) {
    return state.workspace ??= listWorkspace(state.root);
  }

  async workspace() {
    const state = this.#state;
    return { ...await this.#listing(state), focus: state.focus, view: state.view };
  }

  async #locateFocus(source, { path, startLine, endLine = startLine }) {
    const lines = range(startLine === undefined ? 1 : startLine, endLine === undefined ? 1 : endLine);
    const located = await source.locate(path, { allowAbsolute: true });
    if (startLine === undefined && endLine === undefined && (source.marks || languageFor(located.path).id === 'markdown')) {
      return { path: located.path };
    }
    return { path: located.path, ...lines };
  }

  async focus(input) {
    const state = this.#state;
    const selection = await this.#locateFocus(state.source, input);
    if (state === this.#state && !this.#closed) {
      state.focus = selection;
      state.selection = null;
      this.#publish({ type: 'focus', selection });
    }
    return selection;
  }

  async file(path) {
    const { source, highlight, changes } = this.#state;
    const located = await source.locate(path);
    const file = await source.read(located);
    const result = await highlight(file);
    if (result.kind !== 'code' || !changes) return result;
    const lines = file.text ? result.lines.length - Number(file.text.endsWith('\n')) : 0;
    return { ...result, marks: await source.marks(located, lines), deleted: changes.get(located.path)?.status === 'deleted' };
  }

  async asset(path) {
    const { source } = this.#state;
    const file = await source.locate(path);
    const type = imageTypes.get(extname(file.path).toLowerCase());
    if (!type || !imageTypes.has(extname(file.physical ?? file.path).toLowerCase())) {
      throw new ReaderError('not_found', 'The image was not found.');
    }
    const { data } = await source.readBytes(file, 8 * 1024 * 1024);
    if (!data) throw new ReaderError('bad_request', 'The image is too large.');
    return { type, data };
  }

  async links(path) {
    return this.#state.index.links(path);
  }

  async graph(path) {
    return this.#state.index.graph(path);
  }

  async comments() {
    const state = this.#state;
    if (state.view.kind === 'all') return { threads: [], moved: false };
    const request = state.commentRequest = (state.commentRequest ?? 0) + 1;
    const raw = await this.pulls.comments(state.root, state.view);
    const threads = scopedThreads(state.root, state.view, raw.threads);
    const list = await renderComments(state.root, { threads, moved: raw.moved });
    this.#assertCommentScope(state);
    if (request === state.commentRequest) state.threads = new Map(threads.map(thread => [thread.id, thread]));
    return list;
  }

  #assertCommentScope(state) {
    if (state !== this.#state || this.#closed) throw new ReaderError('not_found', 'This comment thread is no longer in the open revision.');
  }

  async editComment({ id, text, resolved }, reply) {
    const state = this.#state;
    if (typeof id !== 'string' || (reply ? typeof text !== 'string' || !text.trim() || text.length > 60_000
      : typeof resolved !== 'boolean')) throw new ReaderError('bad_request', 'Send a thread ID and a valid comment update.');
    const thread = state.threads?.get(id);
    if (!thread) throw new ReaderError('not_found', 'This comment thread is not in the open revision.');
    if (!(reply ? thread.canReply : thread.canResolve)) throw new ReaderError('bad_request', 'This comment action is not available.');
    const assertCurrent = () => this.#assertCommentScope(state);
    try {
      if (reply) await this.pulls.reply(state.root, state.view, thread, text, assertCurrent);
      else await this.pulls.resolveThread(state.root, state.view, thread, resolved, assertCurrent);
    } catch (error) {
      assertCurrent();
      if (['gh_missing', 'gh_auth', 'azdo_auth'].includes(error.code)) throw error;
      throw commentFailed();
    }
    assertCurrent();
    return { ok: true };
  }

  async setSelection(selection) {
    const state = this.#state;
    const value = selection === null ? null : await selectionAt(state.source, selection, false);
    state.selection = value && { path: value.path, start: value.start, end: value.end };
  }

  async getSelection() {
    const { source, selection } = this.#state;
    if (!selection) return null;
    try {
      const { path, start, end, code, language, revision } = await selectionAt(source, selection);
      return { path, range: { start, end }, code, language, revision };
    } catch (error) {
      if (error instanceof ReaderError) return null;
      throw error;
    }
  }

  async ask({ selection, question, lang }) {
    const state = this.#state;
    const { root, source, view } = state;
    const { path, start, end, code, language, revision } = await selectionAt(source, selection, false);
    if (state !== this.#state) throw new ReaderError('bad_request', 'The view changed before the question was sent.');
    const message = buildPrompt({ selection: { path, start, end }, question, lang, root, code, language, view, revision });
    try { await this.send(message); } catch { throw new ReaderError('send_failed', 'Copilot did not accept the question.'); }
  }

  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** @param {import('../contract.js').ServerEvent} event */
  #publish(event) {
    for (const listener of this.#listeners) listener(event);
  }

  close() {
    this.#closed = true;
    this.#watcher?.close();
    clearTimeout(this.#timer);
    this.#listeners.clear();
  }
}
