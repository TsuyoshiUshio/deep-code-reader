import { git, run } from './git.mjs';
import { pullRange, revisionMissing } from './pull-range.mjs';
import { ReaderError } from './workspace.mjs';
import { commentFailed, commentRange } from './comments.mjs';

function remoteUrl(input) {
  const url = /^https:\/\/([a-z0-9.-]+(?::\d+)?)\/([\w.-]+)\/([\w.-]+)\/pull\/\d+\/?$/i.exec(input);
  if (!url || ['.', '..'].includes(url[2]) || ['.', '..'].includes(url[3])) throw revisionMissing();
  return `https://${url[1]}/${url[2]}/${url[3]}.git`;
}

const page = 'pageInfo{hasNextPage endCursor}';
const discussion = 'id url author{login} createdAt body';
const connections = {
  reviewThreads: `id isResolved isOutdated viewerCanReply viewerCanResolve viewerCanUnresolve
    path startLine line diffSide comments(first:100){${page} nodes{${discussion}}}`,
  comments: discussion,
  reviews: discussion,
};
const entry = ({ author, createdAt, body }) => ({ author: author?.login ?? '', date: createdAt, body });
const standalone = (row, file = null, range = null) => ({
  id: String(row.id), url: row.url, file, range, side: 'head', outdated: false,
  resolved: null, canReply: false, canResolve: false, comments: [entry(row)],
});

export function github({ gh = (root, args, input) => run(root, 'gh', args, { input, timeout: 20_000, env: { GH_PROMPT_DISABLED: '1' } }),
  remote = remoteUrl } = {}) {
  const noAccess = () => new ReaderError('gh_no_access', 'GitHub CLI could not read this repository or pull request.');

  async function query(root, args, input) {
    try { return JSON.parse(await gh(root, args, input)); } catch (error) {
      const text = `${error.stderr ?? ''} ${error.message}`;
      if (error.code === 'ENOENT') throw new ReaderError('gh_missing', 'GitHub CLI is not installed.');
      if (/gh auth login|not logged in|requires authentication|HTTP 401|bad credentials/i.test(text)) {
        throw new ReaderError('gh_auth', 'GitHub CLI is not signed in.');
      }
      throw input === undefined ? noAccess() : commentFailed();
    }
  }

  async function graphql(root, { host, owner, name }, number, field) {
    const data = await query(root, ['api', 'graphql', '--hostname', host, '--paginate', '--slurp',
      '-f', `query=query($owner:String!,$name:String!,$number:Int!,$endCursor:String){
        repository(owner:$owner,name:$name){pullRequest(number:$number){headRefOid
          ${field}(first:100,after:$endCursor){${page} nodes{${connections[field]}}}
        }} }`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${number}`]);
    const pulls = data.map(row => row.errors ? null : row.data?.repository?.pullRequest);
    if (!pulls.length || pulls.some(pr => !Array.isArray(pr?.[field]?.nodes))) throw noAccess();
    return { heads: pulls.map(pr => pr.headRefOid), nodes: pulls.flatMap(pr => pr[field].nodes) };
  }

  async function threadComments(root, host, row) {
    const comments = [...row.comments.nodes];
    let cursor = row.comments.pageInfo;
    while (cursor?.hasNextPage) {
      const data = await query(root, ['api', 'graphql', '--hostname', host,
        '-f', `query=query($id:ID!,$cursor:String!){node(id:$id){... on PullRequestReviewThread{
          comments(first:100,after:$cursor){${page} nodes{${discussion}}}
        }}}`, '-f', `id=${row.id}`, '-f', `cursor=${cursor.endCursor}`]);
      const next = data.data?.node?.comments;
      if (data.errors || !next || next.pageInfo?.endCursor === cursor.endCursor) throw noAccess();
      comments.push(...next.nodes);
      cursor = next.pageInfo;
    }
    return comments;
  }

  async function mutate(root, thread, field, input, assertCurrent) {
    const type = field[0].toUpperCase() + field.slice(1);
    const key = field === 'addPullRequestReviewThreadReply' ? 'comment' : 'thread';
    const payload = JSON.stringify({
      query: `mutation($input:${type}Input!){${field}(input:$input){${key}{id}}}`,
      variables: { input },
    });
    assertCurrent();
    // Replies can exceed the Windows command-line limit.
    const data = await query(root, ['api', 'graphql', '--hostname', thread.target.host, '--input', '-'], payload);
    if (data.errors || !data.data?.[field]?.[key]?.id) throw commentFailed();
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
    async comments(root, view) {
      if (view.kind === 'commit') {
        const pages = await query(root, ['api', '--paginate', '--slurp', `repos/{owner}/{repo}/commits/${view.head}/comments`]);
        return { moved: false, threads: pages.flat().map(row => standalone({
          id: row.id, url: row.html_url, author: row.user, createdAt: row.created_at, body: row.body,
        }, row.path ?? null, commentRange(row.line))) };
      }
      const { url } = await query(root, ['pr', 'view', String(view.number), '--json', 'url']);
      const { host, pathname } = new URL(remoteUrl(url));
      const [owner, name] = pathname.slice(1, -4).split('/');
      const repo = { host, owner, name };
      const [reviewThreads, comments, reviews] = await Promise.all(Object.keys(connections)
        .map(field => graphql(root, repo, view.number, field)));
      const threads = await Promise.all(reviewThreads.nodes.map(async row => {
        const items = await threadComments(root, host, row);
        return {
          id: row.id, target: { provider: 'github', host, id: row.id },
          url: items[0]?.url ?? null, file: row.path, side: row.diffSide === 'LEFT' ? 'base' : 'head',
          range: row.isOutdated ? null : commentRange(row.startLine ?? row.line, row.line),
          resolved: row.isResolved, outdated: row.isOutdated, canReply: row.viewerCanReply,
          canResolve: row.isResolved ? row.viewerCanUnresolve : row.viewerCanResolve, comments: items.map(entry),
        };
      }));
      return { moved: [reviewThreads, comments, reviews].some(group => group.heads.some(head => head !== view.head)),
        threads: [...threads, ...[...comments.nodes, ...reviews.nodes].filter(row => row.body?.trim()).map(row => standalone(row))] };
    },
    reply(root, _view, thread, text, assertCurrent) {
      return mutate(root, thread, 'addPullRequestReviewThreadReply', { pullRequestReviewThreadId: thread.target.id, body: text }, assertCurrent);
    },
    resolveThread(root, _view, thread, resolved, assertCurrent) {
      return mutate(root, thread, resolved ? 'resolveReviewThread' : 'unresolveReviewThread', { threadId: thread.target.id }, assertCurrent);
    },
  };
}
