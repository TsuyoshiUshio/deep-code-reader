import { git } from './git.mjs';
import { pullRange } from './pull-range.mjs';
import { ReaderError } from './workspace.mjs';
import { commentFailed, commentRange } from './comments.mjs';

const invalidName = /[\\/\p{Cc}\p{Cs}]/u;
const validName = (name) => name && name !== '.' && name !== '..' && !invalidName.test(name);

function splitDecodedNames(path) {
  try {
    const names = path.replace(/\/$/, '').split('/').map(decodeURIComponent);
    return names.every(validName) ? names : null;
  } catch { return null; }
}

export function azureRepo(url) {
  if (typeof url !== 'string' || /[\p{Cc}\\?#]/u.test(url)) return null;
  const https = /^https:\/\/(?:[^/@]+@)?(dev\.azure\.com|[a-z0-9-]+\.visualstudio\.com)\/(.+)$/i.exec(url);
  const ssh = /^(?:ssh:\/\/)?([^/@:]+)@(ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com)(?::|\/)v3\/(.+)$/i.exec(url);
  if (!https && !ssh) return null;
  const host = (https?.[1] ?? ssh[2]).toLowerCase();
  const modern = host === 'dev.azure.com';
  const parts = splitDecodedNames(https?.[2] ?? ssh[3]);
  if (!parts) return null;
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

  async function query(root, repo, suffix, params, { method = 'GET', body, assertCurrent } = {}) {
    let value;
    try { value = await credential(root, gitUrl(repo)); } catch { throw auth(); }
    const password = /^password=(.+)$/m.exec(value)?.[1];
    if (!password) throw auth();
    const username = /^username=(.*)$/m.exec(value)?.[1] ?? '';
    const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
    const { base, project, repo: name } = repo;
    const url = `${base}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(name)}/pullrequests${suffix}`;
    const failure = method === 'GET' ? noAccess : commentFailed;
    const headers = { Authorization: authorization };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    assertCurrent?.();
    let response;
    try {
      response = await fetch(`${url}?${new URLSearchParams({ 'api-version': '7.1', ...params })}`, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual', signal: AbortSignal.timeout(20_000),
      });
    } catch { throw failure(); }
    if (response.status === 401 || response.status === 203 || (response.status >= 300 && response.status < 400)) throw auth();
    if (!response.ok) throw failure();
    try { return await response.json(); } catch { throw failure(); }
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
    async comments(root, view, repo) {
      if (view.kind !== 'pr') return { moved: false, threads: [] };
      const suffix = `/${view.number}`;
      const iterations = await query(root, repo, `${suffix}/iterations`);
      if (!Array.isArray(iterations?.value)) throw noAccess();
      const iteration = iterations.value.filter(row => row.sourceRefCommit?.commitId === view.head)
        .sort((a, b) => b.id - a.id)[0];
      // Azure DevOps only tracks thread positions when both iteration parameters are sent.
      const rows = await query(root, repo, `${suffix}/threads`, iteration && { $iteration: iteration.id, $baseIteration: 0 });
      if (!Array.isArray(rows?.value)) throw noAccess();
      const threads = rows.value.flatMap(row => {
        if (row.isDeleted) return [];
        const items = (row.comments ?? []).filter(item => !item.isDeleted && item.commentType !== 'system' && item.commentType !== 3);
        if (!items.length) return [];
        const names = new Map([...Object.values(row.identities ?? {}), ...items.map(item => item.author)]
          .filter(person => person?.id && person.displayName).map(person => [person.id.toLowerCase(), person.displayName]));
        const context = row.threadContext;
        const file = context?.filePath?.replace(/^\//, '') || null;
        const side = !context?.rightFileStart && context?.leftFileStart ? 'base' : 'head';
        const start = (side === 'base' ? context?.leftFileStart : context?.rightFileStart)?.line;
        const end = (side === 'base' ? context?.leftFileEnd : context?.rightFileEnd)?.line;
        const status = typeof row.status === 'number' ? [null, 'active', 'fixed', 'wontfix', 'closed', 'bydesign', 'pending'][row.status]
          : row.status?.toLowerCase();
        return [{
          id: String(row.id), target: { provider: 'azdo', repo, id: row.id, parent: items[0].id },
          url: `${gitUrl(repo)}/pullrequest/${view.number}?discussionId=${encodeURIComponent(row.id)}`,
          file, side, range: commentRange(start, end ?? start),
          outdated: Boolean(row.pullRequestThreadContext?.trackingCriteria && file && !start),
          resolved: status ? ['fixed', 'closed', 'wontfix', 'bydesign'].includes(status) : null,
          canReply: true, canResolve: Boolean(status),
          comments: items.map(item => ({ author: item.author?.displayName ?? '', date: item.publishedDate ?? '',
            body: (item.content ?? '').replace(/@(?:<([0-9a-f-]{36})>|([0-9a-f-]{36}))/gi,
              (match, bracketed, plain) => names.has((bracketed ?? plain).toLowerCase())
                ? `@${names.get((bracketed ?? plain).toLowerCase())}` : match) })),
        }];
      });
      return { moved: !iteration, threads };
    },
    async reply(root, view, { target }, text, assertCurrent) {
      const data = await query(root, target.repo, `/${view.number}/threads/${target.id}/comments`, undefined,
        { method: 'POST', body: { content: text, parentCommentId: target.parent, commentType: 1 }, assertCurrent });
      if (!data?.id) throw commentFailed();
    },
    async resolveThread(root, view, { target }, resolved, assertCurrent) {
      const status = resolved ? 'fixed' : 'active';
      const data = await query(root, target.repo, `/${view.number}/threads/${target.id}`, undefined,
        { method: 'PATCH', body: { status }, assertCurrent });
      if (data?.status !== status && data?.status !== (resolved ? 2 : 1)) throw commentFailed();
    },
  };
}
