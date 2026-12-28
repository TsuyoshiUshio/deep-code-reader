import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { renderMarkdown } from '../../src/server/markdown.mjs';

const prefix = '/fixture-reader/';
export const mainPath = 'src/reader/session.mjs';
export const callerPath = 'src/app/canvas.mjs';
export const calleePath = 'src/state/history.mjs';
export const hostilePath = 'fixtures/hostile.mjs';
export const slowPath = 'fixtures/slow.mjs';
export const largePath = 'fixtures/generated.mjs';
export const unicodeLine = '  const title = "灯りのそばでコードを読む";';

const source = [
  'import { createHistory } from "../state/history.mjs";',
  'import { resolveWorkspace, currentDirectory } from "../workspace/resolve.mjs";',
  '',
  '// Keep the last good view visible while the next file loads.',
  'export function startSession(canvas, options = {}) {',
  '  const history = createHistory(options.historyLimit ?? 100);',
  '  const workspace = resolveWorkspace(options.root ?? currentDirectory());',
  unicodeLine,
  '  const session = createSessionState(workspace, history);',
  '',
  '  canvas.on("open", (path) => openCurrentFile(session, path));',
  '  canvas.on("focus", ({ path, start, end }) => {',
  '    updateSelection(session, path, start, end);',
  '  });',
  '',
  '  return { session, title };',
  '}',
  '',
  'function createSessionState(workspace, history) {',
  '  return { workspace, history, file: null, selection: null };',
  '}',
  '',
  'export async function openCurrentFile(session, path) {',
  '  const previous = session.file;',
  '  session.file = await session.workspace.read(path);',
  '  if (session.file !== previous) session.history.push(path);',
  '  clearSelection(session);',
  '  return session.file;',
  '}',
  '',
  'function updateSelection(session, path, start, end) {',
  '  if (!session.file || session.file.path !== path) return;',
  '  session.selection = { path, start, end };',
  '}',
  '',
  'function clearSelection(session) {',
  '  session.selection = null;',
  '}',
  '',
  'export function sessionSummary({ workspace, file }) {',
  '  return `${workspace.name} / ${file?.path ?? "Ready"}`;',
  '}',
];

const styles = [
  { light: '#19263a', dark: '#e7edf7' },
  { light: '#87303f', dark: '#ff9ba7' },
  { light: '#1459a8', dark: '#9bc2ff' },
  { light: '#276246', dark: '#9fd4b4' },
  { light: '#556780', dark: '#a3aec0', italic: true },
];
const tokenPattern = /\/\/.*$|"(?:[^"\\]|\\.)*"|`[^`]*`|\b(?:import|export|function|from|const|return|async|await|if|null)\b|\b\w+(?=\()/g;
function tokens(line) {
  let last = 0;
  const result = [];
  for (const match of line.matchAll(tokenPattern)) {
    const text = match[0];
    if (match.index > last) result.push([0, line.slice(last, match.index)]);
    const style = text.startsWith('//') ? 4 : /^["`]/.test(text) ? 3 :
      /^(import|export|function|from|const|return|async|await|if|null)$/.test(text) ? 1 : 2;
    result.push([style, text]);
    last = match.index + text.length;
  }
  if (last < line.length) result.push([0, line.slice(last)]);
  return result;
}

function view(path, lines, { language = 'javascript', label = 'JavaScript', highlight = true, graph = true } = {}) {
  return { kind: 'code', path, language, languageLabel: label, bytes: Buffer.byteLength(lines.join('\n')),
    marks: [], deleted: false,
    preview: language === 'markdown' ? renderMarkdown(lines.join('\n'), path) : null,
    highlighted: highlight, styles, lines: lines.map(line => highlight ? tokens(line) : [[0, line]]), hasCallGraph: graph };
}

const files = [
  'README.md', 'package.json', 'assets/lantern.svg', 'docs/reading.md', hostilePath, slowPath, largePath, 'fixtures/image.bin',
  'fixtures/oversize.txt', callerPath, 'src/app/settings.mjs', 'src/reader/selection.mjs', mainPath,
  calleePath, 'src/workspace/resolve.mjs', 'src/workspace/files.mjs', 'test/reader/session.test.mjs',
  ...Array.from({ length: 5000 }, (_, i) => `vendor/sample/modules/set-${Math.floor(i / 100)}/fixture-${i}.mjs`),
];

const fileViews = new Map([
  [mainPath, view(mainPath, source)],
  [callerPath, view(callerPath, [
    'import { startSession } from "../reader/session.mjs";', '', 'export function createCanvas(host) {',
    '  return startSession(host.canvas, host.options);', '}', '', 'export function resumeCanvas(host) {',
    '  host.canvas.restorePreviousState();', '  return startSession(host.canvas);', '}',
  ])],
  [calleePath, view(calleePath, [
    '// Keep only the most recent jumps.', '', 'export function createHistory(limit = 100) {',
    '  return new History(limit);', '}', '', 'class History {', '  push(path) {}', '}',
  ])],
  [hostilePath, view(hostilePath, ['<script>globalThis.injected = true</script>',
    'const hostile = "</span><img src=x onerror=alert(1)>";', unicodeLine], { highlight: false })],
  [slowPath, view(slowPath, ['export const slow = true;'])],
  [largePath, view(largePath, Array.from({ length: 12000 }, (_, i) => `const line${i + 1} = "${'long content '.repeat(i === 0 ? 14 : 1)}";`),
    { highlight: false })],
  ['fixtures/image.bin', { kind: 'binary', path: 'fixtures/image.bin', bytes: 768 }],
  ['fixtures/oversize.txt', { kind: 'too-large', path: 'fixtures/oversize.txt', bytes: 10000000 }],
  ['README.md', view('README.md', [
    '# Deep Code Reader', '', '- [x] Read the README', '', '| A | B |', '|---|---|', '| one | two |',
    `| ${'wide'.repeat(28)} | cell |`, '',
    '[Doc](docs/reading.md?plain=1#日本語) · [Here](#bottom) · [Source lines](/src/reader/session.mjs#L5-L8) · [Directory](docs/)', '',
    '![Remote badge](https://example.test/badge.png)', '',
    '<script>ignored</script><img src="https://example.test/badge.png" onerror="ignored()" alt="Another badge">',
    '<h2 id="tab-code">Safe heading</h2><a href="javascript:void(0)" style="color:red">Unsafe link</a>', '',
    ...Array.from({ length: 40 }, (_, i) => [`Paragraph ${i + 1}`, '']).flat(), '## Bottom',
  ], { language: 'markdown', label: 'Markdown', graph: false })],
  ['docs/reading.md', view('docs/reading.md', [
    '# Reading', '', ...Array.from({ length: 34 }, (_, i) => [`Paragraph ${i + 1}`, '']).flat(), '## 日本語', '',
    '[Readme](../README.md)', '', ...Array.from({ length: 30 }, (_, i) => [`Paragraph ${i + 1}`, '']).flat(),
  ],
    { language: 'markdown', label: 'Markdown', graph: false })],
]);

const card = (path, specs) => ({ path, functions: specs.map(([name, line, endLine = line]) =>
  ({ id: `${path}#${name}@${line}`, name, kind: 'function', line, endLine })) });
const center = card(mainPath, [
  ['startSession', 5, 17], ['createSessionState', 19, 21], ['openCurrentFile', 23, 29],
  ['updateSelection', 31, 34], ['clearSelection', 36, 38], ['sessionSummary', 40, 42],
]);
const callers = [
  card(callerPath, [['createCanvas', 3, 5], ['resumeCanvas', 7, 10]]),
  card('test/reader/session.test.mjs', [['verifySession', 8, 16]]),
];
const callees = [
  card(calleePath, [['createHistory', 3, 5]]),
  card('src/workspace/resolve.mjs', [['resolveWorkspace', 6, 14], ['currentDirectory', 18, 21]]),
];
const wire = (from, to, lines, certainty = 'resolved') => ({ from: from.id, to: to.id, lines, certainty });
const [start, create, open, select, clear] = center.functions;
const graph = { kind: 'graph', path: mainPath, language: 'javascript', center, callers, callees, edges: [
  wire(callers[0].functions[0], start, [4]), wire(callers[0].functions[1], start, [9]),
  wire(callers[1].functions[0], open, [10, 13], 'name-match'),
  wire(start, create, [9]), wire(start, open, [11]), wire(start, select, [13]), wire(open, clear, [27]),
  wire(start, callees[0].functions[0], [6]), wire(start, callees[1].functions[0], [7]),
  wire(start, callees[1].functions[1], [7], 'name-match'),
], unresolvedCalls: 3, indexedFiles: 350, truncated: true };

const link = (path, line, name, target, certainty = 'resolved') => {
  const start = fileViews.get(path).lines[line - 1].map(([, text]) => text).join('').lastIndexOf(name);
  return { line, start, end: start + name.length, target: { kind: 'function', name, ...target }, certainty };
};
const links = {
  [mainPath]: [
    link(mainPath, 1, 'createHistory', { path: calleePath, line: 3 }),
    link(mainPath, 6, 'createHistory', { path: calleePath, line: 3 }),
    link(mainPath, 9, 'createSessionState', { path: mainPath, line: 19 }),
    link(mainPath, 27, 'clearSelection', { path: mainPath, line: 36 }, 'name-match'),
  ],
  [calleePath]: [link(calleePath, 4, 'History', { path: calleePath, line: 7, kind: 'class' })],
};

const staticFiles = new Map([
  ['', ['../../src/ui/index.html', 'text/html']],
  ['logo.svg', ['../../assets/logo.svg', 'image/svg+xml']],
  ['style.css', ['../../src/ui/style.css', 'text/css']],
  ...['app', 'i18n', 'dom', 'tree', 'code', 'graph', 'preview', 'scope', 'comments'].map(name =>
    [`${name}.mjs`, [`../../src/ui/${name}.mjs`, 'text/javascript']]),
  ...['questions', 'snippet', 'markdown-links'].map(name => [`shared/${name}.mjs`, [`../../src/shared/${name}.mjs`, 'text/javascript']]),
]);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const all = { kind: 'all' };
const base = '0'.repeat(40);
const options = {
  pr: [
    { kind: 'pr', number: 12, title: 'Improve session navigation', author: 'octocat', date: '2026-05-06' },
    { kind: 'pr', number: 7, title: 'Preserve link targets in Markdown', author: 'mona', date: '2026-05-04' },
    { kind: 'pr', number: 4, title: 'Make history easier to follow', author: 'reader-team', date: '2026-05-03' },
  ],
  commit: [
    { kind: 'commit', sha: 'abcd123'.padEnd(40, '0'), title: 'Document shortcut keys', author: 'mona', date: '2026-05-05' },
    { kind: 'commit', sha: '7890abc'.padEnd(40, '0'), title: 'Ship reader navigation', author: 'octocat', date: '2026-05-04' },
  ],
};
export const oldPath = 'src/reader/obsolete.mjs';
const changes = [
  { path: mainPath, status: 'modified' }, { path: 'README.md', status: 'modified' },
  { path: calleePath, status: 'added' }, { path: oldPath, status: 'deleted' },
  { path: 'src/reader/selection.mjs', status: 'renamed', from: 'src/reader/range.mjs' },
];
const marks = {
  [mainPath]: [{ kind: 'modified', start: 5, end: 6 }, { kind: 'added', start: 7, end: 8 },
    { kind: 'removed', start: 20, end: 20 }, { kind: 'modified', start: 38, end: 39 }],
  ['README.md']: [{ kind: 'removed', start: 0, end: 0 }, { kind: 'modified', start: 37, end: 38 },
    { kind: 'added', start: 60, end: 61 }],
  [calleePath]: [{ kind: 'added', start: 1, end: 9 }],
};

function reviewFixture() {
  const message = (author, text, file = mainPath) => ({
    author, date: '2026-05-06', html: renderMarkdown(text, file, { headings: false }),
  });
  const make = (id, line, comments, options) => ({
    id, path: mainPath, file: mainPath, range: line === null ? null : { start: line, end: line },
    side: 'head', outdated: false, resolved: false, canReply: true, canResolve: true,
    url: `https://github.com/example/reader/pull/12#${id}`, comments, ...options,
  });
  return [
    make('general', null, [message('mona', 'The navigation update is ready for review.')],
      { file: null, path: null, resolved: null, canReply: false, canResolve: false }),
    make('open', 5, [message('octocat', 'Could we name the **session history** here?'),
      message('mona', 'Good idea. I’ll use the same name in the [history module](../state/history.mjs#L3).')]),
    make('second', 5, [message('reviewer', 'Move the lookup after initialization.')]),
    make('resolved', 8, [message('mona', 'This naming issue is already fixed.')], { resolved: true }),
    make('hostile', 12, [message('reviewer', 'Review text <img src=x onerror=alert(1)> <script>bad()</script>')]),
    make('long', 18, [message('octocat', `A longer example:\n\n\`\`\`js\n${'session.goBack(); '.repeat(24)}\n\`\`\`\n\n${'unbroken'.repeat(60)}`)]),
    make('outdated', null, [message('octocat', 'This was on an earlier revision.')], { outdated: true }),
    make('base', 1, [message('mona', 'This file was removed.', oldPath)], { path: oldPath, file: oldPath, side: 'base' }),
    make('external', null, [message('reviewer', 'Continue this discussion on the host.')], { canReply: false, canResolve: false }),
  ].sort((a, b) => (a.file ?? '').localeCompare(b.file ?? '') || (a.range?.end ?? 0) - (b.range?.end ?? 0));
}

export async function startMock({ focus = null, prefs: initialPrefs = {}, askDelay = 0, askFailures = 0,
  extraFiles = 0, scopeFailures = 0, listFailures = 0, clearFailures = 0, review = false, commentFailures = 0,
  replyFailures = 0, revision = false } = {}) {
  let prefs = { lang: 'en', sidebarPinned: false, sidebarWidth: 248, askMinimized: false, ...initialPrefs };
  const workspaceFiles = extraFiles ? [...files, ...Array.from({ length: extraFiles }, (_, i) => `vendor/flat/fixture-${i}.mjs`)] : files;
  let workspace = { name: 'lantern-reader', root: 'Q:\\fixture\\lantern-reader', isGit: true,
    files: workspaceFiles, truncated: false, focus, view: all };
  if (revision) workspace = { ...workspace, view: { kind: 'pr', number: 12, title: options.pr[0].title,
    changes, base, head: '12'.padEnd(40, '0') }, files: [...new Set([...workspaceFiles, ...changes.map(change => change.path)])] };
  const threads = review ? reviewFixture() : [];
  const requests = { ask: [], selection: [], prefs: [], files: [], scopes: [], comments: [], replies: [], resolves: [] };
  const clients = new Set();
  function publish(event) {
    for (const client of clients) client.write(`data: ${JSON.stringify(event)}\n\n`);
  }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const resource = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : null;
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; base-uri 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const json = (data, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const error = (code, status) => json({ error: { code, message: code } }, status);
    try {
      if (resource === 'events' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write(': connected\n\n');
        clients.add(res);
        res.on('close', () => clients.delete(res));
        return;
      }
      if (req.method === 'POST') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (resource === 'api/ask') {
          requests.ask.push(body);
          if (askDelay) await delay(askDelay);
          if (askFailures > 0) {
            askFailures--;
            return error('send_failed', 500);
          }
          return json({ ok: true });
        }
        if (resource === 'api/selection') {
          requests.selection.push(body);
          return json({ ok: true });
        }
        if (resource === 'api/comments/reply' || resource === 'api/comments/resolve') {
          const reply = resource.endsWith('/reply');
          requests[reply ? 'replies' : 'resolves'].push(body);
          const thread = threads.find(thread => thread.id === body.id);
          if (!thread) return error('not_found', 404);
          if (reply && replyFailures-- > 0) return error('comment_failed', 502);
          if (reply) thread.comments.push({ author: 'you', date: '2026-05-07', html: renderMarkdown(body.text, thread.path ?? '') });
          else thread.resolved = body.resolved;
          return json({ ok: true });
        }
        if (resource === 'api/prefs') {
          requests.prefs.push(body);
          prefs = { ...prefs, ...body };
          return json(prefs);
        }
        if (resource === 'api/workspace') {
          if (!/^(?:[a-z]:[\\/]|\/)/i.test(body.root)) return error('bad_request', 400);
          workspace = { ...workspace, name: body.root.split(/[\\/]/).filter(Boolean).at(-1), root: body.root,
            files: /empty$/i.test(body.root) ? [] : workspaceFiles, focus: null, view: all };
          publish({ type: 'workspace-changed' });
          return json(workspace);
        }
        if (resource === 'api/scope') {
          requests.scopes.push(body);
          if (scopeFailures-- > 0 || body.kind === 'all' && clearFailures-- > 0) return error('revision_missing', 404);
          const option = options[body.kind]?.find((row) => row.kind === 'pr' ? row.number === body.number : row.sha === body.sha);
          const id = body.kind === 'pr' ? body.number : body.sha;
          const paths = body.kind === 'commit' ? changes.filter((change) => change.path === 'README.md') : changes;
          const next = body.kind === 'all' ? all : { kind: body.kind, title: option?.title ?? 'Direct revision', base,
            head: option?.sha ?? String(id).padEnd(40, '0'), changes: paths, ...(body.kind === 'pr' && { number: body.number }) };
          const listing = next.kind === 'all' ? workspaceFiles : [...new Set([...workspaceFiles, ...paths.map(({ path }) => path)])].sort();
          workspace = { ...workspace, focus: null, view: next, files: listing };
          publish({ type: 'workspace-changed' });
          return json(workspace);
        }
      }
      if (req.method === 'GET') {
        if (resource === 'api/workspace') return json(workspace);
        if (resource === 'api/prefs') return json(prefs);
        if (resource === 'api/comments') {
          requests.comments.push(workspace.view.kind);
          if (commentFailures-- > 0) return error('gh_no_access', 403);
          return json({ moved: false, threads: workspace.view.kind === 'all' ? [] : threads });
        }
        if (resource === 'api/scopes') {
          if (listFailures-- > 0) return error('gh_no_access', 403);
          return json(options[url.searchParams.get('kind')] ?? []);
        }
        if (resource === 'api/file') {
          const path = url.searchParams.get('path');
          requests.files.push(path);
          const current = workspace;
          if (path === slowPath) await delay(450);
          if (!current.files.includes(path)) return error('not_found', 404);
          const scoped = current.view.kind !== 'all';
          const file = scoped && path === 'docs/reading.md'
            ? { ...view(path, ['# Reading at head']), preview: await renderMarkdown('# Reading at head', path) }
            : fileViews.get(path) ?? view(path, ['// Fixture file', '', 'export function example() {}']);
          return json(!scoped ? file : { ...file, marks: current.view.changes.some(change => change.path === path) ? marks[path] ?? [] : [],
            deleted: path === oldPath });
        }
        if (resource === 'api/links') return json(links[url.searchParams.get('path')] ?? []);
        if (resource === 'api/callgraph') {
          const path = url.searchParams.get('path');
          if (!workspace.files.includes(path)) return error('not_found', 404);
          await delay(150);
          if (path === mainPath) return json(graph);
          const file = fileViews.get(path);
          return json(file?.hasCallGraph ? { ...graph, path, center: card(path, []), callers: [],
            callees: [], edges: [], unresolvedCalls: 0, truncated: false } : { kind: 'unsupported', path, language: file?.language ?? '' });
        }
        const asset = staticFiles.get(resource);
        if (asset) {
          const [file, type] = asset;
          res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
          res.end(await readFile(new URL(file, import.meta.url)));
          return;
        }
      }
      error('not_found', 404);
    } catch {
      if (!res.headersSent) error('internal', 500);
      else res.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}${prefix}`, requests, publish, clients,
    close: () => new Promise(resolve => {
      for (const client of clients) client.end();
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}
