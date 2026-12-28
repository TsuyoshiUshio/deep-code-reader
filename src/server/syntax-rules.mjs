export const field = (node, key) => node?.childForFieldName(key);
const fields = (node, key) => node.childrenForFieldName(key);
const find = (node, type) => node.namedChildren.find((child) => child.type === type);
const text = (node, key) => field(node, key)?.text;
const unquote = (value) => value?.replace(/^(['"])([\s\S]*)\1$/, '$2');
const rows = (kind, types) => Object.fromEntries(types.split(' ').map((type) => [type, kind]));
const named = (node) => field(node, 'name');

const member = (node, object, name) => {
  const spelling = text(node, name);
  return spelling && { name: spelling, at: field(node, name), receiver: text(node, object) ?? node.firstChild?.text ?? '', member: true };
};

const simple = (node) => node && /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(node.text) ? { name: node.text, at: node } : null;

function jsCall(node) {
  const target = field(node, 'function') ?? field(node, 'constructor');
  const call = target?.type === 'member_expression' ? member(target, 'object', 'property') : simple(target);
  return call && { ...call, construct: node.type === 'new_expression' };
}

function jsAssigned(node) {
  const parent = node.parent;
  if (!parent) return null;
  const assignment = {
    variable_declarator: ['value', 'name', 'function'],
    pair: ['value', 'key', 'method'],
    field_definition: ['value', 'property', 'method'],
    public_field_definition: ['value', 'name', 'method'],
    assignment_expression: ['right', 'left', 'function'],
  }[parent.type];
  if (assignment && field(parent, assignment[0])?.id === node.id) {
    const target = field(parent, assignment[1]);
    const name = simple(target)?.name ?? text(target, 'property');
    if (name) return { name, kind: target.type === 'member_expression' ? 'method' : assignment[2], node: parent };
  }
  const ownName = named(node)?.text;
  if (ownName) return { name: ownName, kind: 'function' };
  if (parent.type === 'export_statement' && parent.children.some((child) => child.type === 'default')) {
    return { name: 'default', kind: 'function' };
  }
  return null;
}

function jsImports(node) {
  const spec = unquote(text(node, 'source'));
  if (!spec?.startsWith('.')) return [];
  const clause = find(node, 'import_clause');
  if (!clause) return [];
  return clause.namedChildren.flatMap((child) => {
    if (child.type === 'identifier') return [{ spec, local: child.text, remote: 'default' }];
    if (child.type === 'namespace_import') return [{ spec, local: child.lastNamedChild.text, namespace: true }];
    return child.namedChildren.filter((item) => item.type === 'import_specifier')
      .map((item) => ({ spec, local: text(item, 'alias') ?? text(item, 'name'), remote: text(item, 'name') }));
  });
}

function jsExports(node) {
  if (field(node, 'source')) return [];
  const declaration = field(node, 'declaration');
  const defaultExport = node.children.some((child) => child.type === 'default');
  if (defaultExport) return [{ local: named(declaration)?.text ?? simple(field(node, 'value'))?.name ?? 'default', remote: 'default' }];
  if (declaration) {
    const names = named(declaration) ? [named(declaration)] : declaration.namedChildren.map(named);
    return names.filter(Boolean).map(({ text }) => ({ local: text, remote: text }));
  }
  return find(node, 'export_clause')?.namedChildren.map((item) => ({
    local: text(item, 'name'), remote: text(item, 'alias') ?? text(item, 'name'),
  })) ?? [];
}

function pythonImports(node) {
  const module = text(node, 'module_name');
  return fields(node, 'name').flatMap((item) => {
    if (!['aliased_import', 'dotted_name'].includes(item.type)) return [];
    const symbol = text(item, 'name') ?? item.text;
    const alias = text(item, 'alias');
    if (module) return [
      { spec: module, local: alias ?? symbol, remote: symbol },
      { spec: `${module}${module.endsWith('.') ? '' : '.'}${symbol}`, local: alias ?? symbol, namespace: true },
    ];
    return [{ spec: symbol, local: alias ?? symbol, namespace: true }];
  });
}

function shellPath(node, powershell = false) {
  if (powershell) {
    if (find(node, 'command_invokation_operator')?.text !== '.') return undefined;
    const value = unquote(text(node, 'command_name'));
    const spec = value?.replace(/^\$(?:\{PSScriptRoot\}|PSScriptRoot)(?=[\\/])/i, '.').replaceAll('\\', '/');
    return spec && !/[$`*?]/.test(spec) ? spec : '';
  }
  if (!['.', 'source'].includes(text(node, 'name'))) return undefined;
  const arg = field(node, 'argument');
  return arg && ['word', 'raw_string', 'string'].includes(arg.type) &&
    !/[$`*?]/.test(arg.text) ? unquote(arg.text) : '';
}

const shellImport = (spec) => spec ? [{ spec, wildcard: true }] : [];
const shellName = (node) => node && /^[\w.-]+$/.test(node.text) ? { name: node.text, at: node } : null;

const typeKinds = ['class', 'type'];
const valueKinds = ['function', ...typeKinds];
const inField = (node, keys) => keys.some((key) => field(node.parent, key)?.id === node.id);
const typeName = (node) => ({ name: node.text, at: node, kinds: typeKinds });
const importedType = (node) => ({ ...typeName(node), importedOnly: true });
const value = (node) => ({ name: node.text, at: node, kinds: valueKinds, importedOnly: true });
const qualifier = (node) => inField(node, ['name']) && node.parent.type !== 'qualified_name' ? null : typeName(node);
const patternFields = {
  variable_declarator: ['name'], arrow_function: ['parameter'], catch_clause: ['parameter'], for_in_statement: ['left'],
  required_parameter: ['pattern'], optional_parameter: ['pattern'], pair_pattern: ['value'], assignment_pattern: ['left'],
  assignment: ['left'], default_parameter: ['name'], typed_default_parameter: ['name'], for_statement: ['left'], named_expression: ['name'],
};
const patternParents = new Set(['formal_parameters', 'array_pattern', 'rest_pattern', 'parameters', 'lambda_parameters',
  'typed_parameter', 'pattern_list', 'tuple_pattern', 'list_splat_pattern', 'dictionary_splat_pattern', 'as_pattern_target']);
const binding = (node) => patternParents.has(node.parent.type) || inField(node, patternFields[node.parent.type] ?? []);

export const javascript = {
  definitions: {
    ...rows('function', 'function_declaration generator_function_declaration'),
    ...rows('class', 'class_declaration abstract_class_declaration'),
    ...rows('type', 'interface_declaration type_alias_declaration enum_declaration'),
    method_definition: 'method',
    arrow_function: jsAssigned, function_expression: jsAssigned, generator_function: jsAssigned,
    class: (node) => {
      const result = jsAssigned(node);
      return result && { ...result, kind: 'class' };
    },
  },
  calls: { call_expression: jsCall, new_expression: jsCall },
  imports: { import_statement: jsImports },
  moduleStyle: 'js',
  exports: { export_statement: jsExports },
  references: { identifier: value, shorthand_property_identifier: value, type_identifier: importedType },
  bindings: { identifier: binding, shorthand_property_identifier_pattern: () => true },
  baseClass: (node) => {
    const heritage = find(node, 'class_heritage')?.firstNamedChild;
    return simple(field(heritage, 'value') ?? heritage)?.name;
  },
};

export const python = {
  definitions: {
    class_definition: 'class',
    function_definition: (node) => ({ name: named(node)?.text, kind: node.parent?.parent?.type === 'class_definition' ||
      node.parent?.parent?.parent?.type === 'class_definition' ? 'method' : 'function' }),
  },
  calls: { call: (node) => {
    const target = field(node, 'function');
    return target?.type === 'attribute' ? member(target, 'object', 'attribute') : simple(target);
  } },
  imports: { import_from_statement: pythonImports, import_statement: pythonImports },
  moduleStyle: 'python',
  references: { identifier: value },
  bindings: { identifier: binding },
};

export const csharp = {
  definitions: {
    ...rows('function', 'local_function_statement'),
    ...rows('class', 'class_declaration struct_declaration record_declaration'),
    ...rows('type', 'interface_declaration enum_declaration delegate_declaration'),
    ...rows('method', 'method_declaration constructor_declaration'),
    lambda_expression: csharpAssigned, anonymous_method_expression: csharpAssigned,
  },
  calls: {
    invocation_expression: (node) => {
      const target = field(node, 'function');
      if (target?.type === 'member_access_expression') {
        const name = field(target, 'name');
        const call = member(target, 'expression', 'name');
        return name?.type === 'generic_name' ? { ...call, ...simple(name.firstNamedChild) } : call;
      }
      return simple(target?.type === 'generic_name' ? target.firstNamedChild : target);
    },
    object_creation_expression: (node) => {
      const target = field(node, 'type');
      const call = simple(target?.type === 'generic_name' ? target.firstNamedChild : target);
      return call && { ...call, construct: true };
    },
  },
  references: { identifier: qualifier },
  baseClass: (node) => simple(find(node, 'base_list')?.firstNamedChild)?.name,
};

function csharpAssigned(node) {
  const declarator = node.parent;
  if (declarator?.type === 'variable_declarator' && declarator.lastNamedChild?.id === node.id) {
    return { name: named(declarator)?.text, node: declarator,
      kind: declarator.parent?.parent?.type === 'field_declaration' ? 'method' : 'function' };
  }
  return jsAssigned(node);
}

export const bash = {
  definitions: { function_definition: 'function' },
  calls: { command: (node) => shellPath(node) === undefined ? shellName(field(node, 'name')) : null },
  imports: { command: (node) => shellImport(shellPath(node)) },
  moduleStyle: 'shell',
};

export const powershell = {
  definitions: {
    function_statement: (node) => ({ name: find(node, 'function_name')?.text, kind: 'function' }),
    class_statement: (node) => ({ name: find(node, 'simple_name')?.text, kind: 'class' }),
    enum_statement: (node) => ({ name: find(node, 'simple_name')?.text, kind: 'type' }),
    class_method_definition: (node) => ({ name: find(node, 'simple_name')?.text, kind: 'method' }),
  },
  calls: {
    command: (node) => shellPath(node, true) === undefined ? shellName(field(node, 'command_name')) : null,
    invokation_expression: (node) => {
      const receiver = node.firstNamedChild?.text;
      const at = find(node, 'member_name');
      const name = at?.text;
      if (!name || !receiver) return null;
      const ctor = /^\[([\w]+)\]$/.exec(receiver);
      if (ctor && name.toLowerCase() === 'new') return { name: ctor[1], construct: true };
      return { name, at, receiver, member: true };
    },
  },
  imports: { command: (node) => shellImport(shellPath(node, true)) },
  moduleStyle: 'shell',
  foldNames: true,
  references: { type_identifier: typeName },
};

export const go = {
  definitions: { function_declaration: 'function', method_declaration: 'method', type_spec: 'type', type_alias: 'type' },
  calls: { call_expression: (node) => {
    const target = field(node, 'function');
    return target?.type === 'selector_expression' ? member(target, 'operand', 'field') : simple(target);
  } },
  references: { type_identifier: typeName },
};

export const java = {
  definitions: {
    ...rows('class', 'class_declaration record_declaration enum_declaration'),
    ...rows('type', 'interface_declaration annotation_type_declaration'),
    ...rows('method', 'method_declaration constructor_declaration compact_constructor_declaration'),
  },
  calls: {
    method_invocation: (node) => {
      const name = text(node, 'name');
      const receiver = text(node, 'object');
      return name && { name, at: field(node, 'name'), receiver, member: receiver !== undefined };
    },
    object_creation_expression: (node) => {
      const call = simple(field(node, 'type'));
      return call && { ...call, construct: true };
    },
  },
  references: { identifier: qualifier, type_identifier: typeName },
  baseClass: (node) => simple(field(node, 'superclass')?.firstNamedChild)?.name,
};
