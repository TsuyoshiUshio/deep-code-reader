import { posix as path } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { languageFor } from './languages.mjs';
import { locateFile, readLocated } from './workspace.mjs';
import { extractSymbols } from './symbols.mjs';
import { callResolver } from './resolve-calls.mjs';

const parseLimit = 1024 * 1024;
const indexLimit = 3000;

function distance(from, target) {
  const parts = path.relative(from, path.dirname(target)).split('/').filter(Boolean);
  return parts.length;
}

function minified({ path, text }) {
  return /\.min\.[^/]+$/i.test(path) || /[^\n]{8193}/.test(text);
}

export class SymbolIndex {
  #cache = new Map();
  #building;

  constructor(root) { this.root = root; }

  async #scan(files, selected) {
    const directory = path.dirname(selected);
    const candidates = [...new Set([selected, ...files])].map((file) => ({
      file, language: languageFor(file), distance: distance(directory, file),
    })).filter(({ language }) => language.grammar)
      .sort((a, b) => a.file === selected ? -1 : b.file === selected ? 1 : a.distance - b.distance);
    const next = new Map();
    let indexed = 0, truncated = false;
    for (let i = 0; i < candidates.length;) {
      const width = Math.min(32, indexLimit - indexed + 1);
      const chunk = await Promise.all(candidates.slice(i, i + width).map(async ({ file, language }) => {
        const located = await locateFile(this.root, file).catch(() => null);
        if (!located || located.bytes > parseLimit) return null;
        const key = `${located.mtime}:${located.bytes}`;
        if (this.#cache.get(file)?.key === key) return [file, this.#cache.get(file)];
        const source = await readLocated(located, parseLimit).catch(() => null);
        if (source?.kind !== 'code' || minified(source)) return [file, { key, symbols: null }];
        return [file, { key, symbols: await extractSymbols(source, language) }];
      }));
      for (const entry of chunk) {
        if (!entry) continue;
        if (entry[1].symbols && ++indexed > indexLimit) { truncated = true; break; }
        next.set(...entry);
      }
      if (truncated) break;
      i += width;
      await setImmediate();
    }
    this.#cache = next;
    return { files: new Map([...next].filter(([, entry]) => entry.symbols).map(([file, entry]) => [file, entry.symbols])), truncated };
  }

  /** @returns {Promise<import('../contract.js').CallGraph>} */
  async graph(input, files) {
    const { path: selected } = await locateFile(this.root, input);
    const language = languageFor(selected);
    if (!language.grammar) return { kind: 'unsupported', path: selected, language: language.id };
    this.#building ??= this.#scan(files, selected).finally(() => { this.#building = undefined; });
    const index = await this.#building;
    if (!index.files.has(selected) && !this.#cache.has(selected)) {
      const entry = await readLocated(await locateFile(this.root, selected), parseLimit);
      if (entry.kind === 'code' && !minified(entry)) {
        const symbols = await extractSymbols(entry, language);
        const files = new Map(index.files);
        if (files.size === indexLimit) files.delete([...files.keys()].at(-1));
        files.set(selected, symbols);
        return buildGraph({ ...index, files }, selected, language.id);
      }
    }
    return buildGraph(index, selected, language.id);
  }
}

function buildGraph(index, selected, language) {
  const { files, truncated } = index;
  const resolve = callResolver(files);
  const callers = new Map(), callees = new Map(), edges = new Map();
  const functions = new Map();
  for (const { node } of files.get(selected)?.definitions ?? []) {
    if (node.kind === 'class' || !functions.has(node.id)) functions.set(node.id, node);
  }
  const center = { path: selected, functions: [...functions.values()].sort((a, b) => a.line - b.line) };
  let unresolvedCalls = 0;
  const owners = new Map();
  for (const file of files.values()) for (const symbol of file.definitions) owners.set(symbol, file.path);
  for (const file of files.values()) {
    for (const call of file.calls) {
      const match = resolve(file, call);
      if (!match) {
        if (file.path === selected) unresolvedCalls++;
        continue;
      }
      const toPath = owners.get(match.definition);
      if (file.path !== selected && toPath !== selected) continue;
      const from = call.owner.node, to = match.definition.node;
      if (file.path !== selected) addCard(callers, file.path, from);
      if (toPath !== selected) addCard(callees, toPath, to);
      const key = JSON.stringify([from.id, to.id]);
      if (!edges.has(key)) edges.set(key, { from: from.id, to: to.id, lines: new Set(), certainty: match.certainty });
      const edge = edges.get(key);
      if (match.certainty === 'name-match') edge.certainty = 'name-match';
      edge.lines.add(call.line);
    }
  }
  return { kind: 'graph', path: selected, language, center, callers: cards(callers), callees: cards(callees),
    edges: [...edges.values()].map((edge) => ({ ...edge, lines: [...edge.lines].sort((a, b) => a - b) })),
    unresolvedCalls, indexedFiles: files.size, truncated };
}

function addCard(group, path, node) {
  if (!group.has(path)) group.set(path, new Map());
  group.get(path).set(node.id, node);
}

function cards(group) {
  return [...group].sort(([a], [b]) => a.localeCompare(b)).map(([path, entries]) => ({
    path, functions: [...entries.values()].sort((a, b) => a.line - b.line),
  }));
}
