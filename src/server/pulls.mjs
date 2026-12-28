import { azdo as azureDevOps, azureRepo } from './azdo.mjs';
import { github as gitHub } from './github.mjs';
import { git } from './git.mjs';

async function azureRemote(root) {
  try {
    const remotes = (await git(root, ['remote'])).trim().split(/\r?\n/);
    const name = remotes.includes('origin') ? 'origin' : remotes[0];
    return name ? azureRepo((await git(root, ['remote', 'get-url', '--', name])).replace(/\r?\n$/, '')) : null;
  } catch { return null; }
}

export function pullRequests({ github = gitHub(), azdo = azureDevOps() } = {}) {
  return {
    async list(root) {
      const repo = await azureRemote(root);
      return repo ? azdo.list(root, repo) : github.list(root);
    },
    async resolve(root, number) {
      const repo = await azureRemote(root);
      return repo ? azdo.resolve(root, number, repo) : github.resolve(root, number);
    },
    async comments(root, view) {
      const repo = await azureRemote(root);
      return repo ? azdo.comments(root, view, repo) : github.comments(root, view);
    },
    reply(root, view, thread, text, assertCurrent) {
      return (thread.target.provider === 'azdo' ? azdo : github).reply(root, view, thread, text, assertCurrent);
    },
    resolveThread(root, view, thread, resolved, assertCurrent) {
      return (thread.target.provider === 'azdo' ? azdo : github).resolveThread(root, view, thread, resolved, assertCurrent);
    },
  };
}
