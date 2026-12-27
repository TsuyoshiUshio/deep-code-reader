import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import * as module from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const sandbox = await mkdtemp(path.join(tmpdir(), 'deep-code-reader-bundle-'));
const running = [];
try {
  const copied = path.join(sandbox, 'extension');
  await cp(new URL('../extensions/deep-code-reader/', import.meta.url), copied, { recursive: true });
  const workspace = path.join(sandbox, 'main.ts');
  await writeFile(workspace, 'function work(): void {}\nwork();\n');
  await writeFile(path.join(sandbox, 'README.md'), '# Built preview\n\n- [x] Loaded\n');
  const sdk = `export const createCanvas = (spec) => spec;
    export class CanvasError extends Error {}
    export async function joinSession(options) {
      globalThis.canvas = options.canvases.definitions[0];
      return { send: (message) => { globalThis.sent = message; } };
    }`;
  const stub = `data:text/javascript,${encodeURIComponent(sdk)}`;
  if (module.registerHooks) {
    module.registerHooks({ resolve: (id, context, next) =>
      id === '@microsoft/copilot-sdk/extension' ? { url: stub, shortCircuit: true } : next(id, context) });
  } else {
    const loader = `export async function resolve(id, context, next) {
      return id === '@microsoft/copilot-sdk/extension' ? { url: ${JSON.stringify(stub)}, shortCircuit: true } : next(id, context);
    }`;
    module.register(`data:text/javascript,${encodeURIComponent(loader)}`);
  }
  assert.ok(!(await readdir(copied)).includes('node_modules'));
  await import(pathToFileURL(path.join(copied, 'extension.mjs')).href);
  const canvas = globalThis.canvas;
  assert.match(canvas.icon, /\.png$/);
  assert.equal((await readFile(path.join(copied, canvas.icon))).subarray(1, 4).toString(), 'PNG');
  const ctx = { sessionId: 'smoke', instanceId: 'first', session: { workingDirectory: sandbox } };
  const { url } = await canvas.open(ctx);
  running.push(ctx);
  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.equal((await fetch(url + 'logo.svg')).status, 200);
  assert.equal((await fetch(url + 'shared/questions.mjs')).status, 200);
  const updated = await canvas.open({ ...ctx, input: { path: workspace, startLine: 2 } });
  assert.equal(updated.url, url);
  const state = await fetch(url + 'api/workspace').then((r) => r.json());
  assert.deepEqual(state.focus, { path: 'main.ts', start: 2, end: 2 });
  const separate = { ...ctx, instanceId: 'other' };
  const other = await canvas.open(separate);
  running.push(separate);
  assert.notEqual(other.url, url);
  assert.equal((await fetch(other.url + 'api/workspace').then((r) => r.json())).focus, null);
  const view = await fetch(url + 'api/file?path=main.ts').then((r) => r.json());
  assert.equal(view.highlighted, true);
  const handler = (name) => canvas.actions.find((a) => a.name === name).handler;
  const graph = await handler('get_call_graph')({ ...ctx, input: { path: 'main.ts' } });
  assert.equal(graph.edges[0].to, 'main.ts#work@1');
  assert.equal((await fetch(url + 'api/selection', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ selection: state.focus }) })).status, 200);
  assert.equal((await handler('get_selection')(ctx)).code, 'work();');
  const response = await fetch(url + 'api/ask', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ selection: state.focus, question: { kind: 'preset', id: 'explain' }, lang: 'en' }) });
  assert.equal(response.status, 200);
  assert.match(globalThis.sent.prompt, /work\(\);/);
  assert.deepEqual(await handler('open_file')({ ...ctx, input: { path: 'README.md' } }), { path: 'README.md' });
  const readme = await fetch(url + 'api/file?path=README.md').then((r) => r.json());
  assert.match(readme.preview, /<h1 id="markdown-preview-built-preview">Built preview<\/h1>/);
  assert.match(readme.preview, /<input type="checkbox" disabled checked \/>/);
  console.log('Isolated bundle passed: assets, reopen, two instances, Shiki, Tree-sitter, selection, ask, and Markdown. Only the SDK was stubbed.');
} finally {
  await Promise.all(running.map((ctx) => globalThis.canvas.onClose(ctx)));
  await rm(sandbox, { recursive: true, force: true });
}
