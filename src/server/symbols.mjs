import { readFile } from 'node:fs/promises';
import { Language, Parser } from 'web-tree-sitter';
import { paths } from '../paths.mjs';
import { field } from './syntax-rules.mjs';

let initialized;
const grammars = new Map();

async function grammar(name) {
  initialized ??= readFile(paths.wasm('web-tree-sitter.wasm')).then((wasmBinary) => Parser.init({ wasmBinary }));
  await initialized;
  if (!grammars.has(name)) {
    grammars.set(name, readFile(paths.wasm(`tree-sitter-${name}.wasm`)).then((bytes) => Language.load(bytes)));
  }
  return grammars.get(name);
}

function definition(rule, node) {
  if (typeof rule === 'function') return rule(node);
  if (typeof rule === 'string') {
    const name = field(node, 'name')?.text;
    if (name) return { kind: rule, name };
    if (node.parent?.type === 'export_statement' && node.parent.children.some((child) => child.type === 'default')) {
      return { kind: rule, name: 'default' };
    }
  }
  return null;
}

const nameFields = ['name', 'key', 'property', 'left'];
const span = ({ startPosition, endPosition }) =>
  ({ line: startPosition.row + 1, start: startPosition.column, end: endPosition.column });

export async function extractSymbols(file, language) {
  const loaded = await grammar(language.grammar);
  const parser = new Parser();
  let tree;
  try {
    parser.setLanguage(loaded);
    tree = parser.parse(file.text);
    const { rules } = language;
    const { path } = file;
    const definitions = [], calls = [], references = [], imports = [], exports = [];
    const bound = [];
    let module;
    const make = (name, kind, line, endLine) => ({ id: `${path}#${name}@${line}`, name, kind, line, endLine });
    const top = () => (module ??= { node: make('(module)', 'module', 1, file.text.split('\n').length) });
    const stack = [{ node: tree.rootNode, owner: null, classOwner: null }];
    while (stack.length) {
      let { node, owner, classOwner } = stack.pop();
      const spec = definition(rules.definitions[node.type], node);
      if (spec?.name) {
        const source = spec.node ?? node;
        const line = source.startPosition.row + 1;
        const endLine = Math.max(line, source.endPosition.row + (source.endPosition.column ? 1 : 0));
        const at = span(nameFields.map((key) => field(source, key)).find(Boolean) ?? source);
        const symbol = { node: make(spec.name, spec.kind, line, endLine), at, owner, classOwner,
          baseClass: spec.kind === 'class' ? rules.baseClass?.(node) : undefined };
        definitions.push(symbol);
        if (spec.kind !== 'type') owner = symbol;
        if (spec.kind === 'class') classOwner = symbol;
      }
      const call = typeof rules.calls[node.type] === 'function' && rules.calls[node.type](node);
      if (call) calls.push({ ...call, at: call.at && span(call.at), line: node.startPosition.row + 1, owner: owner ?? top(), classOwner });
      const reference = typeof rules.references?.[node.type] === 'function' && rules.references[node.type](node);
      if (reference) references.push({ ...reference, at: span(reference.at), owner, classOwner });
      if (typeof rules.bindings?.[node.type] === 'function' && rules.bindings[node.type](node)) {
        bound.push({ name: node.text, at: span(node) });
      }
      if (typeof rules.imports?.[node.type] === 'function') imports.push(...rules.imports[node.type](node));
      if (typeof rules.exports?.[node.type] === 'function') exports.push(...rules.exports[node.type](node));
      const children = node.namedChildren;
      for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i], owner, classOwner });
    }
    if (module) definitions.unshift(module);
    const named = new Set(definitions.map(({ at }) => at && `${at.line}:${at.start}`));
    const shadowed = new Set(bound.filter(({ at }) => !named.has(`${at.line}:${at.start}`)).map(({ name }) => name));
    return { path, language, definitions, calls, imports, exports, shadowed,
      references: references.filter(({ at }) => !named.has(`${at.line}:${at.start}`)) };
  } finally {
    tree?.delete();
    parser.delete();
  }
}
