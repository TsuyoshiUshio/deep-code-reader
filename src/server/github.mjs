import { git, run } from './git.mjs';
import { pullRange, revisionMissing } from './pull-range.mjs';
import { ReaderError } from './workspace.mjs';

function remoteUrl(input) {
  const url = /^https:\/\/([a-z0-9.-]+(?::\d+)?)\/([\w.-]+)\/([\w.-]+)\/pull\/\d+\/?$/i.exec(input);
  if (!url || ['.', '..'].includes(url[2]) || ['.', '..'].includes(url[3])) throw revisionMissing();
  return `https://${url[1]}/${url[2]}/${url[3]}.git`;
}

export function github({ gh = (root, args) => run(root, 'gh', args, { timeout: 20_000, env: { GH_PROMPT_DISABLED: '1' } }),
  remote = remoteUrl } = {}) {
  async function query(root, args) {
    try { return JSON.parse(await gh(root, args)); } catch (error) {
      const text = `${error.stderr ?? ''} ${error.message}`;
      if (error.code === 'ENOENT') throw new ReaderError('gh_missing', 'GitHub CLI is not installed.');
      if (/gh auth login|not logged in|requires authentication|HTTP 401|bad credentials/i.test(text)) {
        throw new ReaderError('gh_auth', 'GitHub CLI is not signed in.');
      }
      throw new ReaderError('gh_no_access', 'GitHub CLI could not read this repository or pull request.');
    }
  }

  return {
    async list(root) {
      const [rows, branch] = await Promise.all([
        query(root, ['pr', 'list', '--state', 'open', '--limit', '50',
          '--json', 'number,title,author,updatedAt,headRefName,isCrossRepository']),
        git(root, ['branch', '--show-current']).then((value) => value.trim(), () => ''),
      ]);
      const current = (row) => Boolean(branch && row.headRefName === branch && !row.isCrossRepository);
      return rows.sort((a, b) => Number(current(b)) - Number(current(a)) || b.updatedAt.localeCompare(a.updatedAt))
        .map(({ number, title, author, updatedAt }) => ({ kind: 'pr', number, title, author: author?.login ?? '', date: updatedAt }));
    },
    async resolve(root, number) {
      const { title, url, baseRefOid, headRefOid } = await query(root,
        ['pr', 'view', String(number), '--json', 'number,title,url,baseRefOid,headRefOid']);
      return pullRange(root, { number, title, target: baseRefOid, head: headRefOid }, ({ head, target }) => {
        const specs = [head && `refs/pull/${number}/head`, target].filter(Boolean);
        return git(root, ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential',
          '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '--no-tags',
          '--no-write-fetch-head', '--no-recurse-submodules', '--', remote(url), ...specs],
        { timeout: 60_000, env: { GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' } });
      });
    },
  };
}
