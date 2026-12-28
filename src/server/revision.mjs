import { commitOid, git } from './git.mjs';
import { decodeText, lexicalFile, ReaderError } from './workspace.mjs';

const validSha = (value) => typeof value === 'string' && /^[0-9a-f]{4,64}$/i.test(value);
const fileMode = (mode) => mode.startsWith('100');
const textLimit = 2 * 1024 * 1024;
const revisionMissing = () => new ReaderError('revision_missing', 'The revision could not be read.');

export function agentScope(input = {}) {
  if (input.pr !== undefined && input.commit !== undefined) {
    throw new ReaderError('bad_request', 'Choose either a pull request or a commit.');
  }
  return input.pr !== undefined ? { kind: 'pr', number: input.pr }
    : input.commit !== undefined ? { kind: 'commit', sha: input.commit } : { kind: 'all' };
}

export async function scopes(root, kind, github) {
  if (kind === 'pr') return github.list(root);
  if (kind !== 'commit') throw new ReaderError('bad_request', 'Choose a pull request or commit.');
  if (!await commitOid(root, 'HEAD')) return [];
  const rows = (await git(root, ['log', '-50', '-z', '--no-show-signature', '--format=%H%x00%s%x00%an%x00%aI', 'HEAD', '--'])).split('\0');
  const results = [];
  for (let i = 0; rows[i]; i += 4) {
    results.push({ kind: 'commit', sha: rows[i], title: rows[i + 1], author: rows[i + 2], date: rows[i + 3] });
  }
  return results;
}

async function changesAt(root, { base, head }) {
  const args = ['diff-tree', '-r', '-z', '--raw', '-M', '--relative', '--no-commit-id'];
  const parts = (await git(root, [...args, ...(base ? [base, head] : ['--root', head]), '--'])).split('\0');
  const changes = new Map();
  for (let i = 0; parts[i];) {
    const [before, after, oldOid, newOid, letter] = parts[i++].slice(1).split(' ');
    const oldPath = parts[i++];
    const name = letter.startsWith('R') ? parts[i++] : oldPath;
    if (!fileMode(before) && !fileMode(after)) continue;
    const status = letter.startsWith('R') ? 'renamed' : letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : 'modified';
    const change = { path: name, status, ...(status === 'renamed' && { from: oldPath }) };
    changes.set(name, { change, old: fileMode(before) ? oldOid : null, next: fileMode(after) ? newOid : null });
  }
  return changes;
}

async function treeAt(root, rev) {
  const objects = new Map();
  for (const row of (await git(root, ['ls-tree', '-r', '-l', '-z', rev, '--'])).split('\0')) {
    if (!row) continue;
    const tab = row.indexOf('\t');
    const [mode, , key, size] = row.slice(0, tab).split(/\s+/);
    if (fileMode(mode)) {
      const path = row.slice(tab + 1);
      objects.set(path, { path, key, bytes: Number(size), revision: rev });
    }
  }
  return objects;
}

async function marksAt(root, change, lineCount) {
  if (!change || !change.next || change.old === change.next) return [];
  if (!change.old) return lineCount ? [{ kind: 'added', start: 1, end: lineCount }] : [];
  const patch = await git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '-U0', '--inter-hunk-context=0', change.old, change.next]);
  return [...patch.matchAll(/^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map(([, oldCount = '1', start, count = '1']) =>
    Number(count) ? { kind: Number(oldCount) ? 'modified' : 'added', start: Number(start), end: Number(start) + Number(count) - 1 }
      : { kind: 'removed', start: Number(start), end: Number(start) });
}

function revisionSource(root, objects, deleted, changes) {
  async function batch(files, limit) {
    const small = files.filter((file) => file.bytes <= limit);
    const data = small.length ? await git(root, ['cat-file', '--batch'], {
      encoding: 'buffer', input: small.map(({ key }) => `${key}\n`).join(''),
    }) : Buffer.alloc(0);
    let offset = 0;
    return files.map(({ path, key, bytes }) => {
      if (bytes > limit) return { kind: 'too-large', path, bytes };
      const eol = data.indexOf(10, offset);
      if (eol < 0 || data.toString('ascii', offset, eol) !== `${key} blob ${bytes}` || data[eol + 1 + bytes] !== 10) {
        throw revisionMissing();
      }
      offset = eol + 2 + bytes;
      return { path, key, bytes, data: data.subarray(eol + 1, offset - 1) };
    });
  }

  return {
    async locate(input, options) {
      const { path } = lexicalFile(root, input, options);
      const file = objects.get(path) ?? deleted.get(path);
      if (!file) throw new ReaderError('not_found', 'The file was not found in this revision.');
      return file;
    },
    async read(file, limit = textLimit) { return decodeText((await batch([file], limit))[0]); },
    async readBytes(file, limit) { return (await batch([file], limit))[0]; },
    async readMany(files, limit) { return (await batch(files, limit)).map(decodeText); },
    async list() { return [...objects.keys()]; },
    marks: (file, lines) => marksAt(root, changes.get(file.path), lines),
  };
}

export async function resolveRevision(root, scope, github) {
  let view;
  if (scope.kind === 'pr' && Number.isSafeInteger(scope.number) && scope.number > 0) {
    view = await github.resolve(root, scope.number);
  } else if (scope.kind === 'commit' && validSha(scope.sha)) {
    const head = await commitOid(root, scope.sha);
    if (!head?.startsWith(scope.sha.toLowerCase())) throw revisionMissing();
    const [title, parent] = (await git(root, ['show', '-s', '--no-show-signature', '--format=%s%x00%P', head, '--'])).trimEnd().split('\0');
    const base = parent.split(' ')[0] || null;
    if (base && !await commitOid(root, base)) throw revisionMissing();
    view = { kind: 'commit', title, base, head };
  } else {
    throw new ReaderError('bad_request', 'Use a positive pull request number or commit SHA.');
  }
  const [changes, objects] = await Promise.all([changesAt(root, view), treeAt(root, view.head)]);
  const deleted = new Map();
  if ([...changes.values()].some(({ next }) => !next)) {
    const old = await treeAt(root, view.base);
    for (const [path, { next }] of changes) if (!next && old.has(path)) deleted.set(path, old.get(path));
  }
  return { view: { ...view, changes: [...changes.values()].map(({ change }) => change) },
    source: revisionSource(root, objects, deleted, changes) };
}
