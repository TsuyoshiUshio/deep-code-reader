import { posix as path } from 'node:path';
import { languages } from './languages.mjs';

const scriptKeys = languages.filter(({ rules }) => rules?.moduleStyle === 'js')
  .flatMap(({ keys }) => keys);
const jsReplacements = {
  '.js': ['.ts', '.tsx', '.jsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'],
};
const modulePaths = {
  js(file, spec) {
    const target = path.join(path.dirname(file), spec);
    const ext = path.extname(target);
    return [target, ...(jsReplacements[ext] ?? []).map((key) => target.slice(0, -ext.length) + key),
      ...(!ext ? scriptKeys.flatMap((key) => [target + key, path.join(target, 'index' + key)]) : [])];
  },
  python(file, spec) {
    const dots = /^\.+/.exec(spec)?.[0].length ?? 0;
    const module = spec.slice(dots).replaceAll('.', '/');
    const bases = dots ? [path.join(path.dirname(file), '../'.repeat(dots - 1))] : ['.', 'src'];
    return bases.flatMap((base) => {
      const target = path.join(base, module);
      return [`${target}.py`, `${target}.pyi`, path.join(target, '__init__.py')];
    });
  },
  shell(file, spec) {
    return path.isAbsolute(spec) || /^[a-z]:/i.test(spec) ? [] : [path.join(path.dirname(file), spec)];
  },
};

const only = (items) => items.length === 1 ? items[0] : null;
const selfNames = new Set(['this', 'self', '$this', 'super', 'base', 'cls']);
const baseNames = new Set(['super', 'base']);
const implicitMethods = new Set(['c-sharp', 'java']);
const scopeOf = (symbol) => symbol.owner?.node.kind === 'class' ? null : symbol.owner;

export function callResolver(files) {
  const byFamily = new Map();
  const byFile = new Map();
  for (const file of files.values()) {
    const { language, path } = file;
    const family = language.family;
    if (!byFamily.has(family)) byFamily.set(family, new Map());
    const names = byFamily.get(family);
    const local = new Map();
    byFile.set(path, local);
    for (const symbol of file.definitions) {
      if (symbol.node.kind === 'module') continue;
      const name = fold(language, symbol.node.name);
      if (!local.has(name)) local.set(name, []);
      local.get(name).push(symbol);
      if (!names.has(name)) names.set(name, []);
      names.get(name).push(symbol);
    }
  }
  const imports = new Map();
  for (const file of files.values()) {
    imports.set(file.path, file.imports.map((binding) => ({
      ...binding,
      target: modulePaths[file.language.rules.moduleStyle](file.path, binding.spec)
        .map((candidate) => files.get(candidate)).find((target) => target?.language.family === file.language.family),
    })));
  }
  return (file, call) => {
    const name = fold(file.language, call.name);
    const local = byFile.get(file.path).get(name) ?? [];
    const receiver = fold(file.language, call.receiver);
    const choose = (items, certainty) => {
      const definition = only(items);
      return definition ? { definition, certainty } : null;
    };
    if (call.member && selfNames.has(receiver)) {
      let owner = call.classOwner;
      if (baseNames.has(receiver)) {
        owner = owner?.baseClass && only((byFile.get(file.path).get(fold(file.language, owner.baseClass)) ?? [])
          .filter(({ node }) => node.kind === 'class'));
      }
      return owner ? choose(local.filter((symbol) => symbol.node.kind === 'method' && symbol.classOwner === owner), 'resolved') : null;
    }
    const acceptable = (symbol) => call.kinds ? call.kinds.includes(symbol.node.kind) :
      symbol.node.kind === 'type' ? false : call.construct ? ['class', 'function'].includes(symbol.node.kind) :
      call.member ? symbol.node.kind === 'method' : symbol.node.kind !== 'method';
    const topLevel = (symbol) => call.kinds ? !scopeOf(symbol) : !symbol.owner;
    if (!call.member) {
      for (let scope = call.owner; scope; scope = scope.owner) {
        const scoped = local.filter((symbol) => scopeOf(symbol) === scope && acceptable(symbol));
        if (scoped.length) return choose(scoped, 'resolved');
      }
      if (call.classOwner && implicitMethods.has(file.language.family) && !call.construct) {
        const methods = local.filter((symbol) => symbol.classOwner === call.classOwner && symbol.node.kind === 'method');
        if (methods.length) return choose(methods, 'resolved');
      }
      const global = local.filter((symbol) => topLevel(symbol) && acceptable(symbol));
      if (global.length) return choose(global, 'resolved');
    }
    const bindings = imports.get(file.path).filter((entry) => call.member
      ? entry.namespace && fold(file.language, entry.local) === receiver
      : entry.wildcard || !entry.namespace && fold(file.language, entry.local) === name);
    const imported = new Set();
    for (const binding of bindings) {
      if (!binding.target) continue;
      const remote = fold(file.language, binding.remote) ?? name;
      const names = binding.target.language.rules.exports
        ? binding.target.exports.filter((entry) => entry.remote === remote).map((entry) => entry.local)
        : [remote];
      const found = names.flatMap((name) => byFile.get(binding.target.path).get(name) ?? []);
      for (const symbol of found) if (!symbol.owner && symbol.node.kind !== 'method' &&
        (call.construct || call.kinds ? acceptable(symbol) : symbol.node.kind !== 'type')) imported.add(symbol);
    }
    if (imported.size || bindings.some((binding) => !binding.wildcard)) return choose([...imported], 'resolved');
    if (call.importedOnly) return null;
    // With no binding, an expression such as [].map() or make().run() has no usable receiver.
    if (call.member && (call.construct || !/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(receiver ?? ''))) return null;
    const matches = byFamily.get(file.language.family).get(name) ?? [];
    return choose(matches.filter((symbol) => acceptable(symbol) &&
      (call.member || topLevel(symbol) && !local.includes(symbol))), 'name-match');
  };
}

const fold = (language, name) => language.rules.foldNames ? name?.toLowerCase() : name;
