import { git } from './git.mjs';
import { pullRange } from './pull-range.mjs';
import { ReaderError } from './workspace.mjs';

const invalidName = /[\\/\p{Cc}\p{Cs}]/u;
const validName = (name) => name && name !== '.' && name !== '..' && !invalidName.test(name);

export function azureRepo(url) {
  if (typeof url !== 'string' || /[\p{Cc}\\?#]/u.test(url)) return null;
  const https = /^https:\/\/(?:[^/@]+@)?(dev\.azure\.com|[a-z0-9-]+\.visualstudio\.com)\/(.+)$/i.exec(url);
  const ssh = /^(?:ssh:\/\/)?([^/@:]+)@(ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com)(?::|\/)v3\/(.+)$/i.exec(url);
  if (!https && !ssh) return null;
  const host = (https?.[1] ?? ssh[2]).toLowerCase();
  const modern = host === 'dev.azure.com';
  try {
    // Split before decoding so encoded separators and dot segments cannot change the URL structure.
    const parts = (https?.[2] ?? ssh[3]).replace(/\/$/, '').split('/').map(decodeURIComponent);
    if (!parts.every(validName)) return null;
    if (ssh) {
      const [org, project, repo] = parts;
      return parts.length === 3 ? { base: `https://dev.azure.com/${encodeURIComponent(org)}`, project, repo } : null;
    }
    const org = modern ? parts.shift() : null;
    if (!modern && /^DefaultCollection$/i.test(parts[0])) parts.shift();
    if (parts.length > 2 && parts.at(-3) === '_git' && ['_full', '_optimized'].includes(parts.at(-2))) {
      parts.splice(-2, 1);
    }
    if (parts.at(-2) !== '_git' || parts.length > 3) return null;
    const repo = parts.at(-1);
    return { base: modern ? `https://${host}/${encodeURIComponent(org)}` : `https://${host}`,
      project: parts.length === 2 ? repo : parts[0], repo };
  } catch { return null; }
}

const nonInteractive = { GCM_INTERACTIVE: 'never', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '' };
const auth = () => new ReaderError('azdo_auth', 'Sign in to Azure DevOps by running git fetch in a terminal');
const noAccess = () => new ReaderError('azdo_no_access', 'Azure DevOps could not be read. Check your access to the repository and your connection');

function credentialFill(root, url) {
  const { host, pathname } = new URL(url);
  return git(root, ['-c', 'core.askPass=', 'credential', 'fill'], {
    input: `protocol=https\nhost=${host}\npath=${decodeURIComponent(pathname.slice(1))}\n\n`,
    env: nonInteractive, timeout: 20_000,
  });
}

export function azdo({ credential = credentialFill, fetch = globalThis.fetch, remote = (url) => url } = {}) {
  const gitUrl = ({ base, project, repo }) => `${base}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}`;

  async function query(root, repo, suffix, params) {
    let value;
    try { value = await credential(root, gitUrl(repo)); } catch { throw auth(); }
    const password = /^password=(.+)$/m.exec(value)?.[1];
    if (!password) throw auth();
    const username = /^username=(.*)$/m.exec(value)?.[1] ?? '';
    const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
    const { base, project, repo: name } = repo;
    const url = `${base}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(name)}/pullrequests${suffix}`;
    let response;
    try {
      response = await fetch(`${url}?${new URLSearchParams({ 'api-version': '7.1', ...params })}`, {
        headers: { Authorization: authorization }, redirect: 'manual', signal: AbortSignal.timeout(20_000),
      });
    } catch { throw noAccess(); }
    if (response.status === 401 || response.status === 203 || (response.status >= 300 && response.status < 400)) throw auth();
    if (!response.ok) throw noAccess();
    try { return await response.json(); } catch { throw noAccess(); }
  }

  return {
    async list(root, repo) {
      const [result, branch] = await Promise.all([
        query(root, repo, '', { 'searchCriteria.status': 'active', $top: '50' }),
        git(root, ['branch', '--show-current']).then((value) => value.trim(), () => ''),
      ]);
      if (!Array.isArray(result?.value)) throw noAccess();
      const current = (row) => Boolean(branch && row.sourceRefName === `refs/heads/${branch}` && !row.forkSource);
      return result.value.sort((a, b) => Number(current(b)) - Number(current(a)) || b.creationDate.localeCompare(a.creationDate))
        .map(({ pullRequestId: number, title, createdBy, creationDate: date }) =>
          ({ kind: 'pr', number, title, author: createdBy?.displayName ?? '', date }));
    },
    async resolve(root, number, repo) {
      const result = await query(root, repo, `/${number}`);
      return pullRange(root, { number, title: result?.title,
        target: result?.lastMergeTargetCommit?.commitId, head: result?.lastMergeSourceCommit?.commitId }, ({ head, target }) =>
        git(root, ['-c', 'core.askPass=', '-c', 'http.followRedirects=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false',
          'fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--refmap=', '--',
          remote(gitUrl(repo)), ...[head, target].filter(Boolean)], { timeout: 60_000, env: nonInteractive }));
    },
  };
}
