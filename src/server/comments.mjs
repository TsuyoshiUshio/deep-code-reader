import { createHash } from 'node:crypto';
import { git } from './git.mjs';
import { renderMarkdown } from './markdown.mjs';
import { ReaderError } from './workspace.mjs';

export const commentFailed = () => new ReaderError('comment_failed', 'The host did not confirm the comment update.');

export function scopedThreads(root, view, threads) {
  const scope = JSON.stringify([root, view.kind, view.number, view.base, view.head]);
  return threads.map(thread => ({ ...thread, id: createHash('sha256').update(scope).update(thread.id).digest('base64url') }));
}

export function commentRange(start, end = start) {
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start > 0 && end >= start ? { start, end } : null;
}

function hostLink(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export async function renderComments(root, { threads, moved }) {
  const prefix = (await git(root, ['rev-parse', '--show-prefix'])).replace(/\r?\n$/, '');
  const list = threads.map(({ target, ...thread }) => {
    const { file, range, side, url } = thread;
    const path = file?.startsWith(prefix) ? file.slice(prefix.length) || null : null;
    return { ...thread, url: hostLink(url), path,
      range: moved && side === 'head' ? null : range,
      comments: thread.comments.map(({ author, date, body }) => ({
        author, date, html: renderMarkdown(body, path ?? '', { headings: false, images: Boolean(path) }),
      })) };
  });
  list.sort((a, b) => (a.file ?? '').localeCompare(b.file ?? '') || (a.range?.end ?? 0) - (b.range?.end ?? 0));
  return { threads: list, moved };
}
