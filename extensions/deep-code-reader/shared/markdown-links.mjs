export const headingPrefix = 'markdown-preview-';
export const externalLink = /^(?:https?:|mailto:)/i;

export function workspaceLink(href, currentFile) {
  const [location, ...hash] = href.split('#');
  let pathname, fragment;
  try {
    pathname = decodeURIComponent(location.split('?')[0]);
    fragment = decodeURIComponent(hash.join('#'));
  } catch { return null; }
  if (!pathname) return { path: currentFile, fragment };
  if (pathname.startsWith('//') || /[\\:\0]/.test(pathname)) return null;
  const parts = pathname.startsWith('/') ? [] : currentFile.split('/').slice(0, -1);
  for (const part of pathname.split('/')) {
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return { path: parts.join('/'), fragment };
}
