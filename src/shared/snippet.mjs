/** @param {{ path: string, start: number, end: number }} selection */
export function formatReference({ path, start, end }) {
  return start === end ? `${path}:${start}` : `${path}:${start}-${end}`;
}

/**
 * The one text format for selected code, used by both copy and ask.
 * The fence is longer than any backtick run in the code, so Markdown sources stay intact.
 * @param {{ path: string, start: number, end: number }} selection
 * @param {string} code
 * @param {string} language
 */
export function formatSnippet(selection, code, language) {
  const longestRun = Math.max(0, ...Array.from(code.matchAll(/`+/g), (match) => match[0].length));
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return `\`${formatReference(selection)}\`\n\n${fence}${language}\n${code}\n${fence}\n`;
}
