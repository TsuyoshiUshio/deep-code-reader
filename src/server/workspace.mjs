import { execFile } from 'node:child_process';
import { open, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const git = promisify(execFile);
export const fileCap = 20_000;
const ignored = new Set(['.git', 'node_modules', 'dist', 'build', 'bin', 'obj', '.venv', 'venv', '__pycache__', '.next', 'coverage', 'target']);
export const stripPrefix = (value) => value.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '');
const slash = (value) => path.sep === '\\' ? value.replaceAll('\\', '/') : value;

export class ReaderError extends Error {
  /** @param {import('../contract.js').ErrorCode} code */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const outside = () => new ReaderError('outside_workspace', 'The path is outside the workspace.');
const missing = () => new ReaderError('not_found', 'The file or directory was not found.');
const isInside = (relative) => relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);

export async function workspaceRoot(input) {
  if (typeof input !== 'string' || !path.isAbsolute(stripPrefix(input)) || input.includes('\0')) {
    throw new ReaderError('bad_request', 'An absolute workspace root is required.');
  }
  try {
    const root = stripPrefix(await realpath(stripPrefix(input)));
    if ((await stat(root)).isDirectory()) return root;
  } catch {}
  throw missing();
}

export function lexicalFile(root, input, { allowAbsolute = false } = {}) {
  if (typeof input !== 'string' || !input || input.includes('\0')) {
    throw new ReaderError('bad_request', 'A file path is required.');
  }
  const value = stripPrefix(input);
  const absolute = path.isAbsolute(value);
  if ((!allowAbsolute && (absolute || path.win32.isAbsolute(value))) ||
      (path.win32.isAbsolute(value) && !absolute) || /^[a-z]:/i.test(value) && !absolute ||
      (!absolute && value.split(/[\\/]/).includes('..'))) throw outside();
  if (process.platform === 'win32' && value.slice(absolute ? path.parse(value).root.length : 0).includes(':')) throw outside();
  const resolved = path.resolve(root, value);
  const relative = path.relative(root, resolved);
  if (!isInside(relative)) throw outside();
  return { resolved, path: slash(relative) };
}

export async function locateFile(root, input, options) {
  const { resolved, path: relative } = lexicalFile(root, input, options);
  let physical, info;
  try {
    physical = stripPrefix(await realpath(resolved));
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      // A missing descendant can still be beneath a link that leaves the root.
      for (let parent = path.dirname(resolved); parent !== root && isInside(path.relative(root, parent)); parent = path.dirname(parent)) {
        const target = await realpath(parent).catch(() => null);
        if (target && !isInside(path.relative(root, stripPrefix(target)))) throw outside();
        if (target) break;
      }
    }
    throw missing();
  }
  if (!isInside(path.relative(root, physical))) throw outside();
  try { info = await stat(physical); } catch { throw missing(); }
  if (!info.isFile()) throw missing();
  return { physical, path: relative, bytes: info.size, key: `${info.mtimeMs}:${info.size}` };
}

export async function readLocated(file, limit = 2 * 1024 * 1024) {
  return decodeText(await readLocatedBytes(file, limit));
}

export function decodeText(result) {
  if (!result.data) return result;
  const { path, bytes, key, data } = result;
  if (data.includes(0)) return { kind: 'binary', path, bytes };
  const text = data.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  return { kind: 'code', path, bytes, key, text };
}

export async function readLocatedBytes(file, limit) {
  const { path } = file;
  if (file.bytes > limit) return { kind: 'too-large', path, bytes: file.bytes };
  let handle;
  try {
    handle = await open(file.physical, 'r');
    const info = await handle.stat();
    if (!info.isFile()) throw missing();
    const bytes = info.size;
    if (bytes > limit) return { kind: 'too-large', path, bytes };
    const buffer = Buffer.allocUnsafe(bytes);
    let bytesRead = 0;
    while (bytesRead < bytes) {
      const read = await handle.read(buffer, bytesRead, bytes - bytesRead, bytesRead);
      if (!read.bytesRead) break;
      bytesRead += read.bytesRead;
    }
    return { path, bytes: bytesRead, key: `${info.mtimeMs}:${bytesRead}`, data: buffer.subarray(0, bytesRead) };
  } catch {
    throw missing();
  } finally {
    await handle?.close();
  }
}

export async function readFile(root, input) {
  return readLocated(await locateFile(root, input));
}

async function* walk(root, relative = '') {
  const entries = await readdir(path.join(root, relative), { withFileTypes: true }).catch(() => []);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const next = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory() && !ignored.has(entry.name)) yield* walk(root, next);
    else if (entry.isFile()) yield next;
  }
}

/** @returns {Promise<Omit<import('../contract.js').Workspace, 'focus' | 'view'>>} */
export async function listWorkspace(root) {
  let names;
  try {
    const { stdout } = await git('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root, windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    });
    names = [...new Set(stdout.split('\0').filter(Boolean))].sort();
  } catch {}
  const files = [];
  if (names) {
    for (let i = 0; i < names.length && files.length <= fileCap; i += 64) {
      const found = await Promise.all(names.slice(i, i + 64).map((name) => locateFile(root, name).catch(() => null)));
      files.push(...found.filter(Boolean).map((entry) => entry.path));
    }
  } else {
    for await (const name of walk(root)) {
      files.push(name);
      if (files.length > fileCap) break;
    }
    files.sort();
  }
  return { root, name: path.basename(root) || root, isGit: !!names, files: files.slice(0, fileCap), truncated: files.length > fileCap };
}

export function ignoredWatchPath(filename) {
  return filename?.split(/[\\/]/).some((part) => part === '.git' || part === 'node_modules');
}
