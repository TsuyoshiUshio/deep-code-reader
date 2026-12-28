import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SymbolIndex } from '../src/server/callgraph.mjs';
import { workspaceRoot } from '../src/server/workspace.mjs';
import { diskSource } from '../src/server/source.mjs';
import { fixture } from './helpers.mjs';

async function targets(t, files, path) {
  const symbols = new SymbolIndex(diskSource(await workspaceRoot(await fixture(t, files))));
  const lines = files[path].split('\n');
  return (await symbols.links(path)).map(({ line, start, end, target, certainty }) =>
    `${line} ${lines[line - 1].slice(start, end)} > ${target.path}:${target.line} ${target.kind}${certainty === 'name-match' ? ' ?' : ''}`);
}

test('TypeScript links calls, types, imports, JSX and callbacks, but not shadowed or unimported names', async (t) => {
  assert.deepEqual(await targets(t, {
    'main.tsx': `import { work as run, load, Shape, Base } from './lib';
class Child extends Base<Shape> {
  close() { this.close(); }
}
const 灯り = run("灯り", run);
const view = <Child size={run} />;
function shadow(load: Shape, remote: Remote) { remote(); use(load); return Child; }
new Child()
  .close();`,
    'lib.ts': `export function work() {}
export const load = () => {};
export interface Shape {}
export class Base<T> {}`,
    'other.ts': 'export class Remote {}\nexport function remote() {}',
  }, 'main.tsx'), [
    '1 run > lib.ts:1 function', '1 Shape > lib.ts:3 type', '1 Base > lib.ts:4 class',
    '2 Base > lib.ts:4 class', '2 Shape > lib.ts:3 type',
    '3 close > main.tsx:3 method',
    '5 run > lib.ts:1 function', '5 run > lib.ts:1 function',
    '6 Child > main.tsx:2 class', '6 run > lib.ts:1 function',
    '7 Shape > lib.ts:3 type', '7 Child > main.tsx:2 class',
    '8 Child > main.tsx:2 class',
  ]);
});

test('Python links imported classes, annotations and callbacks', async (t) => {
  assert.deepEqual(await targets(t, {
    'main.py': `from lib import Base, load
class Child(Base):
    def read(self, item: Base): return load(item)
list(map(load, []))
Child()`,
    'lib.py': 'class Base: pass\n@cached\ndef load(x): pass',
  }, 'main.py'), [
    '1 Base > lib.py:1 class', '1 load > lib.py:3 function', '2 Base > lib.py:1 class', '3 Base > lib.py:1 class',
    '3 load > lib.py:3 function', '4 load > lib.py:3 function', '5 Child > main.py:2 class',
  ]);
});

for (const [name, files, path, expected] of [
  ['C#', {
    'Main.cs': `class Main : Base, IRun {
  Level Level { get; }
  List<Item> Read(Item item) { Tools.Open<Item>(Level.High); return new List<Item>(); }
  class Item {}
}`,
    'Lib.cs': 'interface IRun {}\n[Serializable]\nclass Base {}\nenum Level { High }\nstatic class Tools {\n  [Obsolete]\n  public static void Open<T>() {}\n}',
  }, 'Main.cs', [
    '1 Base > Lib.cs:3 class ?', '1 IRun > Lib.cs:1 type ?', '2 Level > Lib.cs:4 type ?',
    '3 Item > Main.cs:4 class', '3 Item > Main.cs:4 class', '3 Tools > Lib.cs:5 class ?', '3 Open > Lib.cs:7 method ?',
    '3 Item > Main.cs:4 class', '3 Level > Lib.cs:4 type ?', '3 Item > Main.cs:4 class',
  ]],
  ['Java', {
    'Main.java': 'class Main extends Base implements Run {\n  Base make(Run run) { Base.open(); return new Base(); }\n}',
    'Base.java': 'class Base { static void open() {} }', 'Run.java': 'interface Run {}',
  }, 'Main.java', [
    '1 Base > Base.java:1 class ?', '1 Run > Run.java:1 type ?', '2 Base > Base.java:1 class ?', '2 Run > Run.java:1 type ?',
    '2 Base > Base.java:1 class ?', '2 open > Base.java:1 method ?', '2 Base > Base.java:1 class ?',
  ]],
  ['Go', {
    'main.go': 'package main\nfunc (s *Server) Run(o Options) { s.stop(); start() }',
    'server.go': 'package main\ntype Server struct{}\ntype Options = int\nfunc (s *Server) stop() {}\nfunc start() {}',
  }, 'main.go', [
    '2 Server > server.go:2 type ?', '2 Options > server.go:3 type ?', '2 stop > server.go:4 method ?', '2 start > server.go:5 function ?',
  ]],
  ['PowerShell', {
    'main.ps1': '. ./lib.ps1\nGet-Thing\n[Item]$x = [Item]::new()\n$x.Open()',
    'lib.ps1': 'function Get-Thing {}\nclass Item {\n  [void] Open() {}\n}',
  }, 'main.ps1', [
    '2 Get-Thing > lib.ps1:1 function', '3 Item > lib.ps1:2 class', '3 Item > lib.ps1:2 class', '4 Open > lib.ps1:3 method ?',
  ]],
  ['Bash', { 'main.sh': 'source ./lib.sh\ngreet world', 'lib.sh': 'greet() { :; }' }, 'main.sh', ['2 greet > lib.sh:1 function']],
]) {
  test(`${name} links names to their only definition`, async (t) => {
    assert.deepEqual(await targets(t, files, path), expected);
  });
}

test('A name with two definitions has no link, and new types leave the call graph unchanged', async (t) => {
  const files = { 'main.go': 'package main\nfunc run(o Options) { Options(o) }', 'a.go': 'package a\ntype Options int', 'b.go': 'package b\ntype Options int' };
  assert.deepEqual(await targets(t, files, 'main.go'), []);
  const symbols = new SymbolIndex(diskSource(await workspaceRoot(await fixture(t, { 'one.go': 'package a\ntype Options int\nfunc run(o int) { Options(o) }' }))));
  const graph = await symbols.graph('one.go');
  assert.deepEqual(graph.center.functions.map(({ name }) => name), ['run']);
  assert.equal(graph.unresolvedCalls, 1);
});
