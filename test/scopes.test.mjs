import assert from 'node:assert/strict';
import { readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { App } from '../src/server/app.mjs';
import { azdo, azureRepo } from '../src/server/azdo.mjs';
import { commitOid, git } from '../src/server/git.mjs';
import { github } from '../src/server/github.mjs';
import { pullRequests } from '../src/server/pulls.mjs';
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

test('GitHub review and commit comments are scoped, sanitized, and written as JSON variables', async t => {
  const root = await repo(t, { 'nested/main.js': 'old', 'outside.js': 'outside' });
  const baseRefOid = await commit(root, 'Base');
  await put(root, 'nested/main.js', 'new');
  const headRefOid = await commit(root, 'Head');
  const url = 'https://github.com/example/reader/pull/42';
  const review = (id, body = id) => ({ id, body, url: `${url}#${id}`, createdAt: '2026-01-01', author: { login: 'reviewer' } });
  const row = (id, options = {}) => ({ id, line: 4, startLine: 3, path: 'nested/main.js', diffSide: 'RIGHT',
    isResolved: false, isOutdated: false, viewerCanResolve: true, viewerCanReply: true,
    comments: { nodes: [review(`${id}-1`, '# Heading\n\n<img src=x onerror=alert(1)> <script>bad()</script>')] }, ...options });
  const writes = [];
  let head = headRefOid;
  const provider = github({ gh: async (_root, args, stdin) => {
    if (args[0] === 'pr') return JSON.stringify({ url, baseRefOid, headRefOid, title: 'Review' });
    if (args.includes('--input')) {
      writes.push(JSON.parse(stdin));
      const { query } = writes.at(-1);
      if (query.includes('unresolveReviewThread')) return '{"errors":[{}]}';
      return JSON.stringify({ data: query.includes('addPullRequest')
        ? { addPullRequestReviewThreadReply: { comment: { id: 'new' } } }
        : { resolveReviewThread: { thread: { id: 'head' } } } });
    }
    if (args[1] !== 'graphql') return JSON.stringify([[{ id: 8, path: 'nested/main.js', line: 1, body: 'Commit note',
      html_url: `${url}#commit`, created_at: '2026', user: { login: 'author' } }], []]);
    assert.ok(args.includes('--paginate') && args.includes('--slurp'));
    assert.ok(args.includes('owner=example') && args.includes('name=reader'));
    const field = /([a-zA-Z]+)\(first:100,after:\$endCursor\)/.exec(args.find(arg => arg.startsWith('query=')))[1];
    const pages = field === 'reviewThreads' ? [[row('head'), row('old', { isOutdated: true })],
      [row('base', { diffSide: 'LEFT', isResolved: true, viewerCanUnresolve: true }), row('outside', { path: 'outside.js' })]]
      : field === 'reviews' ? [[review('empty', ' ')], [review('summary')]] : [[review('general')], []];
    return JSON.stringify(pages.map(nodes => ({ data: { repository: { pullRequest: { headRefOid: head, [field]: { nodes } } } } })));
  } });
  const server = await startServer({ root: path.join(root, 'nested'), scope: { kind: 'pr', number: 42 },
    pulls: pullRequests({ github: provider }) });
  t.after(() => server.close());
  const get = () => fetch(`${server.url}api/comments`).then(r => r.json());
  const post = (route, body) => fetch(`${server.url}api/${route}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const first = await get();
  assert.equal(first.moved, false);
  const threads = Object.fromEntries(first.threads.map(thread => [new URL(thread.url).hash.slice(1).replace(/-1$/, ''), thread]));
  assert.deepEqual(Object.keys(threads).sort(), ['base', 'general', 'head', 'old', 'outside', 'summary']);
  assert.equal(threads.head.path, 'main.js');
  assert.deepEqual(threads.head.range, { start: 3, end: 4 });
  assert.equal(threads.outside.path, null);
  assert.equal(threads.old.range, null);
  assert.equal(threads.base.side, 'base');
  assert.equal(threads.general.canReply, false);
  assert.equal(threads.summary.resolved, null);
  assert.doesNotMatch(threads.head.comments[0].html, /onerror|<script|bad\(\)|\bid=/);
  head = 'f'.repeat(40);
  const moved = await get();
  assert.equal(moved.moved, true);
  assert.equal(moved.threads.find(thread => thread.id === threads.head.id).range, null);
  assert.deepEqual(moved.threads.find(thread => thread.id === threads.base.id).range, { start: 3, end: 4 });
  assert.equal((await post('comments/reply', { id: threads.head.id, text: ' \t ' })).status, 400);
  assert.equal((await post('comments/reply', { id: threads.head.id, text: 'x'.repeat(60_001) })).status, 400);
  assert.equal((await post('comments/resolve', { id: threads.head.id, resolved: 'true' })).status, 400);
  assert.equal((await post('comments/reply', { id: threads.general.id, text: 'reply' })).status, 400);
  const body = '@reader\n確認しました。\n' + '日'.repeat(35_000);
  assert.equal((await post('comments/reply', { id: threads.head.id, text: body })).status, 200);
  assert.equal((await post('comments/resolve', { id: threads.head.id, resolved: true })).status, 200);
  assert.equal((await post('comments/resolve', { id: threads.base.id, resolved: false })).status, 502);
  assert.deepEqual(writes.map(item => item.variables.input),
    [{ pullRequestReviewThreadId: 'head', body }, { threadId: 'head' }, { threadId: 'base' }]);
  assert.equal((await post('scope', rev(headRefOid))).status, 200);
  assert.equal((await post('comments/reply', { id: threads.head.id, text: body })).status, 404);
  const commits = await get();
  assert.equal(commits.threads[0].path, 'main.js');
  assert.equal(commits.threads[0].canReply, false);
  await post('scope', { kind: 'all' });
  assert.deepEqual(await get(), { threads: [], moved: false });
  assert.equal(writes.length, 3);
});

test('Azure DevOps tracks the selected iteration and does not send stale or unconfirmed writes again', async t => {
  const root = await repo(t, { 'nested/main.js': 'old', 'nested/removed.js': 'removed' });
  const base = await commit(root, 'Base');
  await put(root, 'nested/main.js', 'new');
  await rm(path.join(root, 'nested/removed.js'));
  const head = await commit(root, 'Head');
  await git(root, ['remote', 'add', 'origin', 'https://dev.azure.com/fixture/sample/_git/reader']);
  const calls = [];
  let matching = true, blockCredential;
  let notifyCredential;
  const barrier = new Promise(resolve => { notifyCredential = resolve; });
  const person = { id: 'ac96e0aa-b36f-40f3-afcc-201d584428ab', displayName: 'Reader' };
  const provider = azdo({
    credential: async () => {
      if (blockCredential) {
        notifyCredential();
        await blockCredential;
      }
      return 'username=test\npassword=fake\n';
    },
    fetch: async (url, opts) => {
      const { pathname, searchParams } = new URL(url);
      calls.push({ pathname, params: Object.fromEntries(searchParams), method: opts.method, body: opts.body && JSON.parse(opts.body) });
      if (pathname.endsWith('/iterations')) return Response.json({ value: [
        { id: 1, sourceRefCommit: { commitId: base } }, { id: 2, sourceRefCommit: { commitId: matching ? head : base } },
        { id: 3, sourceRefCommit: { commitId: 'f'.repeat(40) } },
      ] });
      if (pathname.endsWith('/threads')) return Response.json({ value: [
        { id: 1, status: 'pending', threadContext: { filePath: '/nested/main.js', rightFileStart: { line: 5 }, rightFileEnd: { line: 6 } },
          comments: [{ id: 1, commentType: 'system' }, { id: 2, isDeleted: true },
            { id: 3, content: `@<${person.id}>`, author: person }] },
        { id: 2, status: 'byDesign', threadContext: { filePath: '/nested/removed.js', leftFileStart: { line: 1 } },
          comments: [{ id: 1, content: 'Base note' }] },
        { id: 3, isDeleted: true, comments: [{ id: 1, content: 'Deleted' }] },
        { id: 4, comments: [{ id: 1, commentType: 'system' }] },
      ] });
      if (opts.method === 'POST') return Response.json({}, { status: 500 });
      if (opts.method === 'PATCH') {
        assert.equal((await post('scope', { kind: 'pr', number: 42 })).status, 200);
        return Response.json({ id: 2, status: 'active' });
      }
      return Response.json({ title: 'Review', lastMergeSourceCommit: { commitId: head }, lastMergeTargetCommit: { commitId: base } });
    },
  });
  const server = await startServer({ root: path.join(root, 'nested'), scope: { kind: 'pr', number: 42 },
    pulls: pullRequests({ azdo: provider }) });
  t.after(() => server.close());
  const get = () => fetch(`${server.url}api/comments`).then(r => r.json());
  const post = (route, body) => fetch(`${server.url}api/${route}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const first = await get();
  assert.equal(first.moved, false);
  assert.deepEqual(calls.at(-1).params, { 'api-version': '7.1', $iteration: '2', $baseIteration: '0' });
  assert.equal(first.threads.length, 2);
  const [right, left] = first.threads;
  assert.equal(right.path, 'main.js');
  assert.equal(right.resolved, false);
  assert.deepEqual(right.range, { start: 5, end: 6 });
  assert.equal(right.comments.length, 1);
  assert.match(right.comments[0].html, /@Reader/);
  assert.equal(left.side, 'base');
  assert.equal(left.resolved, true);
  matching = false;
  const moved = await get();
  assert.equal(moved.moved, true);
  assert.equal(moved.threads[0].range, null);
  assert.equal(moved.threads[1].range.end, 1);
  assert.deepEqual(calls.at(-1).params, { 'api-version': '7.1' });
  const text = '@reader\nこの行を確認しました。';
  assert.equal((await post('comments/reply', { id: right.id, text })).status, 502);
  assert.equal((await post('comments/resolve', { id: left.id, resolved: false })).status, 200);
  await get();
  let unblock;
  blockCredential = new Promise(resolve => { unblock = resolve; });
  const stale = post('comments/reply', { id: right.id, text });
  await barrier;
  assert.equal((await post('scope', { kind: 'all' })).status, 200);
  unblock();
  assert.equal((await stale).status, 404);
  assert.equal((await post('scope', { kind: 'pr', number: 43 })).status, 200);
  assert.equal((await get()).threads.length, 2);
  assert.equal((await post('comments/reply', { id: right.id, text })).status, 404);
  assert.deepEqual(calls.filter(call => call.method !== 'GET').map(call => [call.pathname.split('/threads/')[1], call.method, call.body]), [
    ['1/comments', 'POST', { content: text, parentCommentId: 3, commentType: 1 }],
    ['2', 'PATCH', { status: 'active' }],
  ]);
});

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

async function pullFixture(t, headRef) {
  const origin = await repo(t, { 'f.txt': 'first\n' });
  const base = await commit(origin, 'Initial');
  const remote = await fixture(t);
  await git(origin, ['clone', '--bare', origin, remote]);
  const checkout = await fixture(t);
  await git(origin, ['clone', remote, checkout]);
  await put(origin, 'f.txt', 'only in PR\n');
  const head = await commit(origin, 'Head');
  await git(origin, ['push', remote, `${head}:${headRef}`]);
  await git(origin, ['reset', '--hard', base]);
  await put(origin, 'base.txt', 'new base');
  const baseRefOid = await commit(origin, 'Advance base');
  await git(origin, ['push', remote, `${baseRefOid}:refs/heads/main`]);
  const state = async () => [
    await git(checkout, ['status', '--porcelain=v1']), await git(checkout, ['show-ref', '--head']),
    await readFile(path.join(checkout, '.git/index')), await readFile(path.join(checkout, 'f.txt')),
  ];
  return { base, baseRefOid, head, remote, checkout, state };
}

test('GitHub PR fetch resolves the merge base without changing the checkout', async (t) => {
  const { base, baseRefOid, head, remote, checkout, state } = await pullFixture(t, 'refs/pull/23/head');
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

test('Azure DevOps clone URLs normalize to an HTTPS repository', () => {
  const modern = { base: 'https://dev.azure.com/org', project: 'My Project', repo: 'Reader%20Tools' };
  const legacy = { ...modern, base: 'https://org.visualstudio.com' };
  for (const [url, expected] of [
    ['https://person@DEV.Azure.com/org/My%20Project/_git/_full/Reader%2520Tools/', modern],
    ['https://dev.azure.com/org/_git/Reader', { ...modern, project: 'Reader', repo: 'Reader' }],
    ['https://person@ORG.VisualStudio.com/DefaultCollection/My%20Project/_git/_optimized/Reader%2520Tools', legacy],
    ['https://org.visualstudio.com/DefaultCollection/_git/Reader', { ...legacy, project: 'Reader', repo: 'Reader' }],
    ['https://org.visualstudio.com/My%20Project/_git/Reader%2520Tools', legacy],
    ['git@SSH.dev.azure.com:v3/org/My%20Project/Reader%2520Tools/', modern],
    ['org@vs-ssh.visualstudio.com:v3/org/My%20Project/Reader%2520Tools', modern],
    ['ssh://git@ssh.dev.azure.com/v3/org/My%20Project/Reader%2520Tools', modern],
    ['ssh://org@vs-ssh.visualstudio.com/v3/org/My%20Project/Reader%2520Tools', modern],
    ...[
      'https://dev.azure.com.evil.test/org/project/_git/repo',
      'https://org.visualstudio.com.evil.test/project/_git/repo',
      'http://dev.azure.com/org/project/_git/repo',
      'ssh://git@ssh.dev.azure.com.evil.test/v3/org/project/repo',
      'https://dev.azure.com/org/./_git/repo',
      'https://dev.azure.com/org/project/_git/%2e%2E',
      'https://dev.azure.com/org/project/_git/repo%2Fother',
      'https://dev.azure.com/org/project/_git/repo%0Apassword=other',
      'https://dev.azure.com/org/project/_git/repo\n',
      'https://dev.azure.com/org/project/_git/repo%FF',
    ].map((url) => [url, null]),
  ]) assert.deepEqual(azureRepo(url), expected, url);
});

const azureClone = 'https://dev.azure.com/org/My%20Project/_git/Reader%20Tools';
const fakeCredential = async () => 'username=reader\r\npassword=mock=token\r\n\r\n';

test('Azure DevOps lists PRs and opens a change without writing refs, index, FETCH_HEAD or worktree', async (t) => {
  const sourceRef = 'refs/heads/deleted-source';
  const { base, baseRefOid, head, remote, checkout, state } = await pullFixture(t, sourceRef);
  await git(remote, ['--git-dir=.', 'config', 'uploadpack.allowAnySHA1InWant', 'true']);
  await git(remote, ['--git-dir=.', 'update-ref', '-d', sourceRef]);
  await git(checkout, ['remote', 'set-url', 'origin', azureClone]);
  const before = await state();
  const title = 'Feature';
  const row = (pullRequestId, creationDate, sourceRefName, extra) =>
    ({ pullRequestId, creationDate, sourceRefName, title, createdBy: { displayName: 'Reader' }, ...extra });
  const provider = azdo({
    credential: async (_root, url) => {
      assert.equal(url, azureClone);
      return fakeCredential();
    },
    remote: () => remote,
    fetch: async (input, { headers, redirect }) => {
      const url = new URL(input);
      const path = '/org/My%20Project/_apis/git/repositories/Reader%20Tools/pullrequests';
      assert.equal(url.origin, 'https://dev.azure.com');
      assert.equal(headers.Authorization, `Basic ${Buffer.from('reader:mock=token').toString('base64')}`);
      assert.equal(redirect, 'manual');
      if (url.pathname === `${path}/23`) {
        return Response.json({ title, lastMergeSourceCommit: { commitId: head }, lastMergeTargetCommit: { commitId: baseRefOid } });
      }
      assert.equal(url.pathname, path);
      assert.equal(url.searchParams.get('searchCriteria.status'), 'active');
      return Response.json({ value: [
        row(24, '2026-01-02', 'refs/heads/elsewhere'),
        row(23, '2026-01-01', 'refs/heads/main'),
        row(25, '2026-01-03', 'refs/heads/main', { forkSource: {} }),
      ] });
    },
  });
  const app = new App(() => {}, pullRequests({ azdo: provider }));
  t.after(() => app.close());
  await app.setWorkspace(checkout);
  assert.deepEqual(await app.scopes('pr'), [[23, '2026-01-01'], [25, '2026-01-03'], [24, '2026-01-02']]
    .map(([number, date]) => ({ kind: 'pr', number, title, author: 'Reader', date })));
  assert.equal(await commitOid(checkout, head), null);
  assert.equal(await commitOid(checkout, baseRefOid), null);
  const { view } = await app.setScope(agentScope({ pr: 23 }));
  assert.deepEqual(view, { kind: 'pr', number: 23, title, base, head, changes: [{ path: 'f.txt', status: 'modified' }] });
  assert.equal(text(await app.file('f.txt')), 'only in PR\n');
  assert.deepEqual(await state(), before);
  await assert.rejects(readFile(path.join(checkout, '.git/FETCH_HEAD')), { code: 'ENOENT' });
});

test('Azure DevOps sign-in redirects and inaccessible PRs appear as distinct HTTP errors', async (t) => {
  const root = await repo(t, {});
  await git(root, ['remote', 'add', 'origin', azureClone]);
  const provider = azdo({ credential: fakeCredential, fetch: async (url) =>
    url.includes('/pullrequests?') ? Response.redirect('https://example.test/sign-in') : new Response(null, { status: 404 }) });
  const server = await startServer({ root, send: () => {}, pulls: pullRequests({ azdo: provider }) });
  t.after(() => server.close());
  const list = await fetch(`${server.url}api/scopes?kind=pr`);
  assert.equal(list.status, 401);
  assert.equal((await list.json()).error.code, 'azdo_auth');
  const resolve = await fetch(`${server.url}api/scope`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(agentScope({ pr: 23 })) });
  assert.equal(resolve.status, 403);
  assert.equal((await resolve.json()).error.code, 'azdo_no_access');
});

test('PR routing uses origin before other remotes and falls back to the first remote', async (t) => {
  const root = await repo(t, {});
  const provider = (name) => ({ list: () => name, resolve: () => name });
  const pulls = pullRequests({ github: provider('github'), azdo: provider('azdo') });
  await git(root, ['remote', 'add', 'a-azure', azureClone]);
  await git(root, ['remote', 'add', 'origin', 'https://github.com/example/reader']);
  assert.equal(await pulls.list(root), 'github');
  assert.equal(await pulls.resolve(root, 23), 'github');
  await git(root, ['remote', 'set-url', 'origin', azureClone]);
  assert.equal(await pulls.list(root), 'azdo');
  assert.equal(await pulls.resolve(root, 23), 'azdo');
  await git(root, ['remote', 'remove', 'origin']);
  assert.equal(await pulls.list(root), 'azdo');
  await git(root, ['remote', 'remove', 'a-azure']);
  assert.equal(await pulls.list(root), 'github');
});
