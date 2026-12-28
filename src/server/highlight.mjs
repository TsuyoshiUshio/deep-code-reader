import { createHighlighterCore } from 'shiki/core';
import { createOnigurumaEngine } from 'shiki/engine/oniguruma';
import light from '@shikijs/themes/github-light-default';
import dark from '@shikijs/themes/github-dark-default';
import { languageFor } from './languages.mjs';
import { renderMarkdown } from './markdown.mjs';

let highlighter;
const loads = new Map();
const plainStyle = { light: light.colors['editor.foreground'], dark: dark.colors['editor.foreground'] };

async function tokenizer(language) {
  highlighter ??= createHighlighterCore({
    themes: [light, dark], langs: [], engine: createOnigurumaEngine(import('shiki/wasm')),
  });
  const core = await highlighter;
  if (!loads.has(language.id)) loads.set(language.id, core.loadLanguage(language.load()));
  await loads.get(language.id);
  return core;
}

/** @returns {Promise<import('../contract.js').FileView>} */
async function render(file) {
  if (file.kind !== 'code') return file;
  const language = languageFor(file.path);
  const styles = [plainStyle];
  let preview = null;
  if (language.id === 'markdown') {
    try { preview = renderMarkdown(file.text, file.path); } catch {}
  }
  const result = { kind: 'code', path: file.path, bytes: file.bytes, language: language.id,
    languageLabel: language.label, hasCallGraph: !!language.grammar, styles, preview, marks: [], deleted: false };
  const source = file.text.split('\n');
  const plain = () => ({ ...result, highlighted: false, lines: source.map((line) => line ? [[0, line]] : []) });
  if (!language.load || file.bytes > 400 * 1024 || source.some((line) => line.length > 16_384)) return plain();
  const core = await tokenizer(language);
  const tokens = core.codeToTokensWithThemes(file.text, {
    lang: language.id, themes: { light: light.name, dark: dark.name },
  });
  if (tokens.length !== source.length || tokens.some((line, i) => line.map((token) => token.content).join('') !== source[i])) return plain();
  const byStyle = new Map([[JSON.stringify(plainStyle), 0]]);
  const lines = tokens.map((line) => line.map(({ content, variants }) => {
    const style = { light: variants.light.color ?? plainStyle.light, dark: variants.dark.color ?? plainStyle.dark };
    const font = Math.max(0, variants.light.fontStyle ?? 0) | Math.max(0, variants.dark.fontStyle ?? 0);
    if (font & 1) style.italic = true;
    if (font & 2) style.bold = true;
    const key = JSON.stringify(style);
    if (!byStyle.has(key)) byStyle.set(key, styles.push(style) - 1);
    return [byStyle.get(key), content];
  }));
  return { ...result, highlighted: true, lines };
}

export function createHighlighter() {
  const cache = new Map();
  return async (file) => {
    if (file.kind !== 'code') return file;
    const key = JSON.stringify([file.path, file.key]);
    const result = cache.get(key) ?? render(file);
    cache.delete(key);
    cache.set(key, result);
    if (cache.size > 24) cache.delete(cache.keys().next().value);
    try { return await result; } catch (error) { cache.delete(key); throw error; }
  };
}
