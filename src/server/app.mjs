import { watch } from 'node:fs';
import { extname } from 'node:path';
import { SymbolIndex } from './callgraph.mjs';
import { createHighlighter } from './highlight.mjs';
import { languageFor } from './languages.mjs';
import { buildPrompt } from './ask.mjs';
import { ignoredWatchPath, listWorkspace, locateFile, readFile, readLocatedBytes, ReaderError, workspaceRoot } from './workspace.mjs';

const imageTypes = new Map(Object.entries({
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.avif': 'image/avif',
}));

const badRange = () => new ReaderError('bad_request', 'Use a valid 1-based inclusive line range.');

function range(start, end) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) throw badRange();
  return { start, end };
}

async function selectionAt(root, selection, includeLongCode = true) {
  const lines = range(selection?.start, selection?.end);
  const file = await readFile(root, selection.path);
  if (file.kind !== 'code') throw new ReaderError('bad_request', 'Select lines in a text file under 2 MB.');
  const source = file.text.split('\n');
  if (lines.end > source.length) throw badRange();
  return { path: file.path, ...lines, language: languageFor(file.path).id,
    code: includeLongCode || lines.end - lines.start < 400 ? source.slice(lines.start - 1, lines.end).join('\n') : '' };
}

export class App {
  #state;
  #watcher;
  #timer;
  #closed = false;
  #listeners = new Set();

  constructor(send) { this.send = send; }

  async setWorkspace(input, focusInput) {
    const root = await workspaceRoot(input);
    const workspace = await listWorkspace(root);
    const focus = focusInput ? await this.#locateFocus(root, focusInput) : null;
    if (this.#closed) throw new ReaderError('internal', 'The canvas is closed.');
    this.#watcher?.close();
    clearTimeout(this.#timer);
    const state = { root, workspace: Promise.resolve(workspace), focus, selection: null,
      index: new SymbolIndex(root), highlight: createHighlighter() };
    this.#state = state;
    try {
      const watcher = watch(root, { recursive: true, persistent: false }, (_, filename) => {
        if (ignoredWatchPath(filename)) return;
        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => {
          if (this.#state !== state || this.#closed) return;
          state.workspace = null;
          this.#publish({ type: 'workspace-changed' });
        }, 180);
      });
      watcher.on('error', () => watcher.close());
      this.#watcher = watcher;
    } catch {}
    this.#publish({ type: 'workspace-changed' });
    if (focus) this.#publish({ type: 'focus', selection: focus });
    return { ...workspace, focus };
  }

  #listing(state) {
    return state.workspace ??= listWorkspace(state.root);
  }

  async workspace() {
    const state = this.#state;
    return { ...await this.#listing(state), focus: state.focus };
  }

  async #locateFocus(root, { path, startLine, endLine = startLine }) {
    const lines = range(startLine === undefined ? 1 : startLine, endLine === undefined ? 1 : endLine);
    const located = await locateFile(root, path, { allowAbsolute: true });
    if (startLine === undefined && endLine === undefined && languageFor(located.path).id === 'markdown') {
      return { path: located.path };
    }
    return { path: located.path, ...lines };
  }

  async focus(input) {
    const state = this.#state;
    const selection = await this.#locateFocus(state.root, input);
    if (state === this.#state && !this.#closed) {
      state.focus = selection;
      state.selection = null;
      this.#publish({ type: 'focus', selection });
    }
    return selection;
  }

  async file(path) {
    const { root, highlight } = this.#state;
    return highlight(await readFile(root, path));
  }

  async asset(path) {
    const file = await locateFile(this.#state.root, path);
    const type = imageTypes.get(extname(file.path).toLowerCase());
    if (!type || !imageTypes.has(extname(file.physical).toLowerCase())) {
      throw new ReaderError('not_found', 'The image was not found.');
    }
    const { data } = await readLocatedBytes(file, 8 * 1024 * 1024);
    if (!data) throw new ReaderError('bad_request', 'The image is too large.');
    return { type, data };
  }

  async graph(path) {
    const state = this.#state;
    const { files } = await this.#listing(state);
    return state.index.graph(path, files);
  }

  async setSelection(selection) {
    const state = this.#state;
    const value = selection === null ? null : await selectionAt(state.root, selection, false);
    state.selection = value && { path: value.path, start: value.start, end: value.end };
  }

  async getSelection() {
    const { root, selection } = this.#state;
    if (!selection) return null;
    try {
      const { path, start, end, code, language } = await selectionAt(root, selection);
      return { path, range: { start, end }, code, language };
    } catch (error) {
      if (error instanceof ReaderError) return null;
      throw error;
    }
  }

  async ask({ selection, question, lang }) {
    const { root } = this.#state;
    const { path, start, end, code, language } = await selectionAt(root, selection, false);
    const message = buildPrompt({ selection: { path, start, end }, question, lang, root, code, language });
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
