import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SymbolIndex } from '../src/server/callgraph.mjs';
import { workspaceRoot } from '../src/server/workspace.mjs';
import { diskSource } from '../src/server/source.mjs';
import { fixture, put } from './helpers.mjs';

const edgeTo = (graph, name, from) => graph.edges.find((edge) =>
  edge.to.includes(`#${name}@`) && (!from || edge.from.includes(`#${from}@`)));

async function index(t, files) {
  const root = await workspaceRoot(await fixture(t, files));
  const symbols = new SymbolIndex(diskSource(root));
  return { root, graph: (path) => symbols.graph(path) };
}

test('JavaScript resolves local and imported calls, not arbitrary same-file members or ambiguous names', async (t) => {
  const { root, graph } = await index(t, {
    'main.js': `import { work as runTask } from './helpers.js';
import * as ns from './other';
const push = () => {};
function run() {
  run();
  runTask();
  runTask();
  ns.work2();
  ns.privateFn();
  x.push();
  x.get();
  ambiguous();
  unique();
}
class Foo {
  constructor() {}
  open = () => this.close();
  close() {}
  get() {}
}
new Foo();
new unknown.Foo();`,
    'helpers.ts': 'export function work() {}',
    'other/index.mjs': 'export const work2 = () => {};\nfunction privateFn() {}',
    'a.js': 'function ambiguous() {}\nfunction unique() {}',
    'b.js': 'function ambiguous() {}',
    'from.js': `import './main.js';\nrun();`,
    'x.py': 'def unique(): pass',
    'literal.js': 'const example = { join() {}, toString() {} };\n[1, 2].join();\nmakeSomething().toString();',
  });
  const main = await graph('main.js');
  assert.deepEqual(edgeTo(main, 'work').lines, [6, 7]);
  assert.equal(edgeTo(main, 'work').certainty, 'resolved');
  assert.equal(edgeTo(main, 'work2').certainty, 'resolved');
  assert.equal(edgeTo(main, 'unique').certainty, 'name-match');
  assert.equal(edgeTo(main, 'get').certainty, 'name-match');
  assert.equal(edgeTo(main, 'close', 'open').certainty, 'resolved');
  assert.equal(edgeTo(main, 'Foo').from, 'main.js#(module)@1');
  assert.equal(edgeTo(main, 'run', 'run').from, edgeTo(main, 'run', 'run').to);
  assert.deepEqual(main.callers.map(({ path }) => path), ['from.js']);
  assert.equal(main.unresolvedCalls, 4);
  for (const name of ['push', 'privateFn', 'ambiguous']) assert.equal(edgeTo(main, name), undefined);
  assert.equal((await graph('literal.js')).edges.length, 0);
  await put(root, 'helpers.ts', 'export function work() {}\nexport function also() {}');
  assert.equal((await graph('helpers.ts')).center.functions.find(({ name }) => name === 'also').line, 2);
});

test('JSX, TypeScript and TSX parse assigned definitions, defaults and constructions', async (t) => {
  const { graph } = await index(t, {
    'render.jsx': `import Component from './Component.js';\nconst render = () => <div>{Component()}</div>;`,
    'Component.tsx': `export default function Component() { return <main/>; }`,
    'main.ts': `import { Component as renamed } from './alias.js';\nclass Item { constructor() {} }\nfunction run(): Item {\n  renamed();\n  return new Item();\n}`,
    'alias.tsx': 'const implementation = () => <div/>;\nexport { implementation as Component };',
  });
  assert.equal(edgeTo(await graph('render.jsx'), 'Component', 'render').certainty, 'resolved');
  const main = await graph('main.ts');
  assert.equal(edgeTo(main, 'implementation', 'run').certainty, 'resolved');
  assert.equal(edgeTo(main, 'Item', 'run').to, 'main.ts#Item@2');
});

test('Python resolves package, relative, and namespace imports plus methods on self', async (t) => {
  const { graph } = await index(t, {
    'pkg/main.py': `from .helper import action as invoke
from . import sibling
import pkg.helper as helper
class Reader:
  def run(self):
    invoke()
    helper.action()
    sibling.other()
    self.done()
  def done(self): pass
Reader()`,
    'pkg/helper.py': 'def action(): pass',
    'pkg/sibling.py': 'def other(): pass',
  });
  const result = await graph('pkg/main.py');
  assert.deepEqual(edgeTo(result, 'action').lines, [6, 7]);
  assert.equal(edgeTo(result, 'other').certainty, 'resolved');
  assert.equal(edgeTo(result, 'done').certainty, 'resolved');
  assert.equal(edgeTo(result, 'Reader').certainty, 'resolved');
  assert.equal(result.unresolvedCalls, 0);
});

test('C# distinguishes constructor targets, local functions, named lambdas, and this/base calls', async (t) => {
  const { graph } = await index(t, { 'Main.cs': `class Parent { protected void Better() {} }
class Item : Parent {
  Item() {}
  void Work() {}
  void Run() {
    void Local() { Work(); this.Work(); other.Work(); base.Better(); }
    Action callback = () => new Item();
    Local();
    callback();
  }
}` });
  const result = await graph('Main.cs');
  assert.equal(edgeTo(result, 'Item', 'callback').to, 'Main.cs#Item@2');
  assert.equal(edgeTo(result, 'Local', 'Run').certainty, 'resolved');
  assert.equal(edgeTo(result, 'callback', 'Run').certainty, 'resolved');
  assert.equal(edgeTo(result, 'Better', 'Local').certainty, 'resolved');
  assert.equal(edgeTo(result, 'Work', 'Local').certainty, 'name-match');
});

test('Bash and PowerShell resolve literal sourced files; PowerShell folds names', async (t) => {
  const { graph } = await index(t, {
    'run.sh': "source './helper.sh'\n. ./other.sh\nrun() { task; next; run; }\nrun",
    'helper.sh': 'task() { echo task; }',
    'other.sh': 'next() { :; }',
    'run.ps1': `. "$PSScriptRoot/helper.ps1"\nfunction Invoke-Run { invoke-task; Invoke-Run }\nInvoke-Run`,
    'helper.ps1': 'function Invoke-Task { Write-Output "task" }',
  });
  const bash = await graph('run.sh');
  assert.equal(edgeTo(bash, 'task').certainty, 'resolved');
  assert.equal(edgeTo(bash, 'next').certainty, 'resolved');
  assert.equal(edgeTo(bash, 'run', 'run').from, edgeTo(bash, 'run', 'run').to);
  const ps = await graph('run.ps1');
  assert.equal(edgeTo(ps, 'Invoke-Task').certainty, 'resolved');
  assert.equal(edgeTo(ps, 'Invoke-Run', 'Invoke-Run').from, edgeTo(ps, 'Invoke-Run', 'Invoke-Run').to);
});

test('Go and Java also resolve same-file calls; unsupported data skips the index', async (t) => {
  const { graph } = await index(t, {
    'main.go': 'package main\nfunc work() {}\nfunc main() { work() }',
    'Main.java': 'class Main {\n void work() {}\n void run() { this.work(); }\n}',
    'data.json': '{}',
  });
  const [go, java, data] = await Promise.all([graph('main.go'), graph('Main.java'), graph('data.json')]);
  assert.equal(edgeTo(go, 'work', 'main').certainty, 'resolved');
  assert.equal(edgeTo(java, 'work', 'run').certainty, 'resolved');
  assert.equal(data.kind, 'unsupported');
});
