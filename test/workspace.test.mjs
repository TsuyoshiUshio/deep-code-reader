import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { createHighlighter } from '../src/server/highlight.mjs';
import { listWorkspace, locateFile, readFile, workspaceRoot } from '../src/server/workspace.mjs';
import { fixture, put } from './helpers.mjs';

test('git listing is scoped to the workspace and omits ignored and deleted files', async (t) => {
  const root = await fixture(t, { '.gitignore': 'ignored.js\n', 'elsewhere.js': '', 'sub/staged.js': '', 'sub/deleted.js': '' });
  const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: root, windowsHide: true });
  git('init', '-q');
  git('add', '.');
  await rm(path.join(root, 'sub/deleted.js'));
  await put(root, 'sub/new.js', '');
  await put(root, 'sub/ignored.js', '');
  const workspace = await listWorkspace(path.join(root, 'sub'));
  assert.equal(workspace.isGit, true);
  assert.deepEqual(workspace.files, ['new.js', 'staged.js']);
});

test('non-git walk skips generated directories and file reads contain links', async (t) => {
  const root = await workspaceRoot(await fixture(t, { 'one.js': '', 'node_modules/no.js': '' }));
  const external = await fixture(t, { 'outside.js': 'secret' });
  const workspace = await listWorkspace(root);
  assert.equal(workspace.isGit, false);
  assert.deepEqual(workspace.files, ['one.js']);
  await symlink(external, path.join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const name of ['../one.js', 'C:\\elsewhere.js', '\\\\localhost\\share\\file', 'link/outside.js', 'link/missing.js',
    path.join(root, 'one.js')]) {
    await assert.rejects(readFile(root, name), { code: 'outside_workspace' });
  }
  assert.equal((await locateFile(root, path.join(root, 'one.js'), { allowAbsolute: true })).path, 'one.js');
});

test('highlighting loses no text or rows, including a BOM, CRLF and whitespace', async (t) => {
  const lines = ['// comment 🐙', '\tconst greeting = "こんにちは";  ', '', ''];
  const root = await fixture(t, { 'crlf.ts': `\ufeff${lines.join('\r\n')}` });
  const highlight = createHighlighter();
  const view = await highlight(await readFile(root, 'crlf.ts'));
  assert.equal(view.highlighted, true);
  assert.ok(view.styles.some((style) => style.light !== style.dark));
  assert.deepEqual(view.lines.map((line) => line.map(([_, text]) => text).join('')), lines);
  await put(root, 'crlf.ts', 'const changed = "A longer line";');
  const changed = await highlight(await readFile(root, 'crlf.ts'));
  assert.match(changed.lines[0].map(([, text]) => text).join(''), /changed/);
});

test('classifies binary and oversized files and leaves long text unstyled', async (t) => {
  const root = await fixture(t, { 'nul.js': Buffer.from([65, 0, 66]), 'huge.ts': 'x'.repeat(2 * 1024 * 1024 + 1),
    'long.js': 'const x = 1;\n'.repeat(35_000), 'plain.txt': 'plain' });
  const highlight = createHighlighter();
  assert.equal((await readFile(root, 'nul.js')).kind, 'binary');
  assert.equal((await readFile(root, 'huge.ts')).kind, 'too-large');
  assert.deepEqual((await highlight(await readFile(root, 'long.js'))).lines[0], [[0, 'const x = 1;']]);
  assert.equal((await highlight(await readFile(root, 'plain.txt'))).highlighted, false);
});
