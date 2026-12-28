import { headingPrefix, workspaceLink } from './shared/markdown-links.mjs';
import { el } from './dom.mjs';

export function followWorkspaceLink(event, path, openFile, jump) {
  const link = event.target.closest('a[data-workspace-link]');
  if (!link) return;
  event.preventDefault();
  const href = link.dataset.workspaceLink;
  const target = workspaceLink(href, path);
  const lines = /^L([1-9]\d*)(?:-L?([1-9]\d*))?$/i.exec(target?.fragment ?? '');
  const range = lines && { start: Number(lines[1]), end: Number(lines[2] ?? lines[1]) };
  if (target && href.startsWith('#') && !range && jump) {
    if (target.fragment) jump(target.fragment);
  } else if (target || jump) openFile(target?.path || '.', range, { fragment: target?.fragment, flash: Boolean(range), focusTab: true });
}

export function createPreview(openFile) {
  const article = el('article', { class: 'markdown' });
  const panel = el('div', { class: 'tabpanel preview-panel', role: 'tabpanel', id: 'panel-preview',
    'aria-labelledby': 'tab-preview', tabindex: '0', hidden: true }, article);
  let path, html;

  function jump(fragment) {
    const heading = article.querySelector(`#${CSS.escape(headingPrefix + fragment)}`);
    if (heading) panel.scrollTop += heading.getBoundingClientRect().top - panel.getBoundingClientRect().top - 12;
  }

  panel.addEventListener('click', event => followWorkspaceLink(event, path, openFile, jump));

  return {
    panel, jump,
    render(view, keepScroll) {
      const next = view?.preview ?? null;
      if (path !== view?.path || html !== next) {
        path = view?.path;
        html = next;
        article.innerHTML = html ?? '';
      }
      if (!keepScroll) panel.scrollTop = 0;
    },
  };
}
