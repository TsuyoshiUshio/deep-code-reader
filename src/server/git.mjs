import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export function run(cwd, program, args, { input, env, ...options } = {}) {
  const task = exec(program, args, { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ...env }, ...options });
  if (input !== undefined) {
    task.child.stdin.on('error', () => {});
    task.child.stdin.end(input);
  }
  return task.then(({ stdout }) => stdout);
}

export const git = (root, args, options) => run(root, 'git', args, options);
export const commitOid = (root, sha) => git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${sha}^{commit}`])
  .then((oid) => oid.trim(), () => null);
