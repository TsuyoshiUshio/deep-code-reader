import MarkdownIt from 'markdown-it';
import GithubSlugger from 'github-slugger';
import sanitizeHtml from 'sanitize-html';
import { externalLink, headingPrefix, workspaceLink } from '../shared/markdown-links.mjs';

const markdown = new MarkdownIt({ html: true, linkify: true });

markdown.core.ruler.push('preview', ({ tokens, Token }) => {
  const slugger = new GithubSlugger();
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === 'heading_open') {
      const text = tokens[i + 1].children.map(child => {
        if (child.type === 'softbreak' || child.type === 'hardbreak') return ' ';
        return ['text', 'code_inline', 'image'].includes(child.type) ? child.content : '';
      }).join('');
      token.attrSet('id', headingPrefix + slugger.slug(text));
    } else if (token.type === 'list_item_open' && tokens[i + 1]?.type === 'paragraph_open') {
      const children = tokens[i + 2]?.children;
      const first = children?.[0];
      const task = first?.type === 'text' && /^\[([ xX])\][ \t]+/.exec(first.content);
      if (!task) continue;
      first.content = first.content.slice(task[0].length);
      const box = new Token('html_inline', '', 0);
      box.content = `<input type="checkbox" disabled${task[1] === ' ' ? '' : ' checked'}> `;
      children.unshift(box);
    }
  }
});

const headings = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
const allowedTags = [...headings, 'a', 'p', 'div', 'span', 'strong', 'b', 'em', 'i', 's', 'del', 'strike',
  'pre', 'code', 'ul', 'ol', 'li', 'blockquote', 'hr', 'br', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'img', 'details', 'summary', 'kbd', 'input', 'sub', 'sup', 'dl', 'dt', 'dd'];
const heading = (tagName, { id, align }) => ({
  tagName, attribs: { ...(id?.startsWith(headingPrefix) ? { id } : {}), ...(align ? { align } : {}) },
});

export function renderMarkdown(text, file = '', { headings: headingIds = true, images = true } = {}) {
  const source = text.replace(/^---[ \t]*\r?\n(?=[\w-]+[ \t]*:)(?:[^\n]*\n)*?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/, '\n');
  return sanitizeHtml(markdown.render(source), {
    allowedTags,
    allowedAttributes: {
      a: ['href', 'title', 'target', 'rel', 'data-workspace-link'], img: ['src', 'alt', 'title', 'width', 'height'],
      span: ['title'], input: ['type', 'disabled', 'checked'], ol: ['start'], details: ['open'],
      ...Object.fromEntries(headings.map(tag => [tag, ['id']])),
      '*': [{ name: 'align', values: ['left', 'center', 'right'] }],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowProtocolRelative: false,
    nonTextTags: ['script', 'style', 'textarea', 'option', 'iframe', 'form'],
    transformTags: {
      ...Object.fromEntries(headings.map(tag => [tag, headingIds ? heading : () => ({ tagName: tag, attribs: {} })])),
      a: (_, { href = '', title }) => {
        href = href.trim();
        const attribs = title ? { title } : {};
        if (externalLink.test(href)) Object.assign(attribs, { href, target: '_blank', rel: 'noopener noreferrer' });
        else if (href && !/^[^/?#]*:|^[/\\]{2}|[\x00-\x1f]/.test(href)) {
          Object.assign(attribs, { href: '#', 'data-workspace-link': href });
        }
        return { tagName: 'a', attribs };
      },
      img: (_, { src = '', alt = '', title, width, height }) => {
        src = src.trim();
        if (/^https?:/i.test(src) || src.startsWith('//')) {
          return { tagName: 'span', attribs: { title: src }, text: alt };
        }
        const local = images && src && !src.startsWith('#') && workspaceLink(src, file);
        if (!local?.path) return { tagName: 'span', attribs: {}, text: alt };
        return { tagName: 'img', attribs: { src: `api/asset?${new URLSearchParams({ path: local.path })}`, alt,
          ...(title ? { title } : {}), ...(width ? { width } : {}), ...(height ? { height } : {}) } };
      },
      input: (_, attributes) => attributes.type === 'checkbox'
        ? { tagName: 'input', attribs: { type: 'checkbox', disabled: '', ...(Object.hasOwn(attributes, 'checked') ? { checked: '' } : {}) } }
        : { tagName: 'span', attribs: {} },
    },
  });
}
