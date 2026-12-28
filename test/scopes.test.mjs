import assert from 'node:assert/strict';
import { readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { App } from '../src/server/app.mjs';
import { git } from '../src/server/git.mjs';
import { github } from '../src/server/github.mjs';
import { agentScope } from '../src/server/revision.mjs';
import { startServer } from '../src/server/server.mjs';
import { fileCap } from '../src/server/workspace.mjs';
import { fixture, put } from './helpers.mjs';

async function repo(t, files) {
  const root = await fixture(t, files);
  await git(root, ['init', '-b', 'main']);
  await git(root, ['config', 'user.name', 'Reader Tester']);
  await git(root, ['config', 'user.email', 'reader@example.test']);
  await git(root, ['config', 'core.autocrlf', 'false']);
  await git(root, ['config', 'diff.interHunkContext', '9']);
  return root;
}

async function commit(root, title) {
  await git(root, ['add', '-A']);
  await git(root, ['commit', '-m', title]);
  return (await git(root, ['rev-parse', 'HEAD'])).trim();
}

const text = (view) => view.lines.map((line) => line.map(([, value]) => value).join('')).join('\n');
const rev = (sha) => ({ kind: 'commit', sha });

test('commit scope reads historical files, graph, selection and prompt inside a subfolder', async (t) => {
  const folder = 'nested';
  const main = `${folder}/日本 a.js`;
  const long = Array.from({ length: 403 }, (_, i) => `line ${i}`).join('\n');
  const root = await repo(t, { [main]: 'first\r\nbefore\r\nlast\r\ntail\r\n', 'outside.txt': 'outside',
    [`${folder}/lib.js`]: 'export function helper() {}', [`${folder}/old.txt`]: long, [`${folder}/from.txt`]: 'rename me' });
  const base = await commit(root, 'Original');
  await put(root, main, 'first\r\nimport { helper } from "./lib.js";\r\nlast\r\nhelper();\r\n');
  await put(root, `${folder}/added.txt`, 'new\n');
  await put(root, 'outside.txt', 'different');
  await rename(path.join(root, folder, 'from.txt'), path.join(root, folder, 'to.txt'));
  await rm(path.join(root, folder, 'old.txt'));
  const head = await commit(root, 'Update');
  await put(root, main, 'disk only');
  await put(root, `${folder}/lib.js`, 'disk only');
  const sent = [];
  const server = await startServer({ root: path.join(root, folder), scope: rev(head), focus: { path: path.join(root, main) },
    send: (message) => sent.push(message) });
  t.after(() => server.close());
  const { app } = server;
  const get = (route) => fetch(server.url + 'api/' + route).then((r) => r.json());
  const post = (route, body) => fetch(server.url + 'api/' + route, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }).then((r) => r.json());
  const workspace = await get('workspace');
  assert.deepEqual(workspace.files, ['added.txt', 'lib.js', 'old.txt', 'to.txt', '日本 a.js']);
  assert.equal(workspace.truncated, false);
  assert.deepEqual(workspace.view, { kind: 'commit', title: 'Update', base, head, changes: [
    { path: 'added.txt', status: 'added' }, { path: 'old.txt', status: 'deleted' },
    { path: 'to.txt', from: 'from.txt', status: 'renamed' }, { path: '日本 a.js', status: 'modified' },
  ] });
  assert.deepEqual(workspace.focus, { path: '日本 a.js' });
  assert.deepEqual((await get('scopes?kind=commit')).map(({ sha, title, author }) => [sha, title, author]),
    [[head, 'Update', 'Reader Tester'], [base, 'Original', 'Reader Tester']]);
  const file = await get(`file?${new URLSearchParams({ path: '日本 a.js' })}`);
  assert.match(text(file), /helper\(\);\n$/);
  assert.doesNotMatch(text(file), /\r|disk only/);
  assert.deepEqual(file.marks, [{ kind: 'modified', start: 2, end: 2 }, { kind: 'modified', start: 4, end: 4 }]);
  assert.deepEqual((await app.file('added.txt')).marks, [{ kind: 'added', start: 1, end: 1 }]);
  assert.deepEqual((await app.file('to.txt')).marks, []);
  const unchanged = await app.file('lib.js');
  assert.equal(text(unchanged), 'export function helper() {}');
  assert.deepEqual(unchanged.marks, []);
  const old = await app.file('old.txt');
  assert.equal(text(old), long);
  assert.equal(old.deleted, true);
  assert.deepEqual(old.marks, []);
  assert.equal((await app.graph('日本 a.js')).edges[0].to, 'lib.js#helper@1');
  const selection = { path: 'old.txt', start: 1, end: 402 };
  await post('selection', { selection });
  assert.equal((await app.getSelection()).revision, base);
  await post('ask', { selection, question: { kind: 'free', text: 'Read it' }, lang: 'en' });
  assert.match(sent[0].prompt, new RegExp(`git show "${base}:\\./old\\.txt"`));
  assert.match(sent[0].prompt, new RegExp(`Head: ${head}`));
  assert.equal((await post('scope', rev('-abcd'))).error.code, 'bad_request');
  assert.equal((await post('scope', rev('000000000000'))).error.code, 'revision_missing');
  await git(root, ['branch', 'abcdef12', base]);
  assert.equal((await post('scope', rev('abcdef12'))).error.code, 'revision_missing');
  assert.equal((await get('workspace')).view.head, head);
  assert.equal((await app.getSelection()).revision, base);
  assert.equal((await post('scope', rev(base))).view.base, null);
  assert.equal(await app.getSelection(), null);
  const all = await post('scope', { kind: 'all' });
  assert.equal(all.view.kind, 'all');
  assert.equal(text(await app.file('日本 a.js')), 'disk only');
});

test('merge commit compares the first parent, marks removals and drops a stale scope', async (t) => {
  const root = await repo(t, { 'lines.txt': 'gone\nkeep\nremoved\nalso\n', 'other.txt': 'base' });
  const initial = await commit(root, 'First');
  await git(root, ['checkout', '-b', 'side']);
  await put(root, 'lines.txt', 'keep\nalso\n');
  const side = await commit(root, 'Side');
  await git(root, ['checkout', 'main']);
  await put(root, 'other.txt', 'main');
  const base = await commit(root, 'Main');
  await git(root, ['merge', '--no-ff', 'side', '-m', 'Merge side']);
  const head = (await git(root, ['rev-parse', 'HEAD'])).trim();
  let finish, ready;
  const waiting = new Promise((resolve) => { ready = resolve; });
  const app = new App(() => {}, { resolve() { return new Promise((resolve) => { finish = resolve; ready(); }); } });
  t.after(() => app.close());
  await app.setWorkspace(root);
  const slow = app.setScope({ kind: 'pr', number: 1 });
  await waiting;
  const view = await app.setScope(agentScope({ commit: head.slice(0, 12) }));
  finish({ kind: 'pr', number: 1, title: 'Slow', base: initial, head: side });
  await slow;
  assert.equal(view.view.base, base);
  assert.deepEqual(view.files, ['lines.txt', 'other.txt']);
  assert.equal((await app.workspace()).view.head, head);
  assert.deepEqual((await app.file('lines.txt')).marks, [
    { kind: 'removed', start: 0, end: 0 }, { kind: 'removed', start: 1, end: 1 },
  ]);
  assert.throws(() => agentScope({ pr: 1, commit: head }), { code: 'bad_request' });
});

test('revision listing caps unchanged files without dropping late changes or deletions', async (t) => {
  const root = await repo(t, { 'z-deleted.txt': 'old' });
  const oid = (await git(root, ['hash-object', '-w', '--stdin'], { input: 'unchanged' })).trim();
  await git(root, ['update-index', '--index-info'], { input: Array.from({ length: fileCap }, (_, i) =>
    `100644 ${oid}\ta${String(i).padStart(5, '0')}.txt\n`).join('') });
  await git(root, ['add', 'z-deleted.txt']);
  await git(root, ['commit', '-m', 'Large tree']);
  await git(root, ['rm', 'z-deleted.txt']);
  await put(root, 'z-added.txt', 'new');
  await git(root, ['add', 'z-added.txt']);
  await git(root, ['commit', '-m', 'Update']);
  const head = (await git(root, ['rev-parse', 'HEAD'])).trim();
  const app = new App(() => {});
  t.after(() => app.close());
  await app.setWorkspace(root);
  const { files, truncated } = await app.setScope(rev(head));
  assert.equal(truncated, true);
  assert.equal(files.length, fileCap);
  assert.deepEqual(files.slice(-3), ['a19997.txt', 'z-added.txt', 'z-deleted.txt']);
});

test('PR fetch resolves the merge base without writing refs, index, FETCH_HEAD or worktree', async (t) => {
  const origin = await repo(t, { 'f.txt': 'first\n' });
  const base = await commit(origin, 'Initial');
  const remote = await fixture(t);
  await git(origin, ['clone', '--bare', origin, remote]);
  const checkout = await fixture(t);
  await git(origin, ['clone', remote, checkout]);
  await put(origin, 'f.txt', 'only in PR\n');
  const head = await commit(origin, 'Head');
  await git(origin, ['push', remote, `${head}:refs/pull/23/head`]);
  await git(origin, ['reset', '--hard', base]);
  await put(origin, 'base.txt', 'new base');
  const baseRefOid = await commit(origin, 'Advance base');
  await git(origin, ['push', remote, `${baseRefOid}:refs/heads/main`]);
  const state = async () => [
    await git(checkout, ['status', '--porcelain=v1']), await git(checkout, ['show-ref', '--head']),
    await readFile(path.join(checkout, '.git/index')), await readFile(path.join(checkout, 'f.txt')),
  ];
  const before = await state();
  const title = 'Feature "\nexample';
  const gh = github({ remote: () => remote, gh: async (_root, args) => JSON.stringify(args[1] === 'list' ? [
    { number: 24, title: 'Newer', author: { login: 'a' }, updatedAt: '2026-01-02', headRefName: 'elsewhere' },
    { number: 23, title, author: null, updatedAt: '2026-01-01', headRefName: 'main' },
  ] : { title, baseRefOid, headRefOid: head }) });
  const sent = [];
  const app = new App((message) => sent.push(message), gh);
  t.after(() => app.close());
  await app.setWorkspace(checkout);
  assert.deepEqual((await app.scopes('pr')).map(({ number }) => number), [23, 24]);
  assert.equal(await git(checkout, ['cat-file', '-e', head]).then(() => true, () => false), false);
  const scope = agentScope({ pr: 23 });
  const { view } = await app.setScope(scope);
  assert.equal(view.base, base);
  assert.equal(text(await app.file('f.txt')), 'only in PR\n');
  await app.ask({ selection: { path: 'f.txt', start: 1, end: 1 }, question: { kind: 'free', text: 'Read it' }, lang: 'en' });
  assert.ok(sent[0].prompt.includes(`PR #23 ${JSON.stringify(title)}`));
  assert.match(sent[0].prompt, /only in PR/);
  await app.setScope(scope);
  assert.deepEqual(await state(), before);
  await assert.rejects(readFile(path.join(checkout, '.git/FETCH_HEAD')), { code: 'ENOENT' });
});
