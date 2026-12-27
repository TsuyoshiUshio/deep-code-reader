import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const bundled = typeof DCR_BUNDLED !== 'undefined' && DCR_BUNDLED;
const packages = resolve(here, '../node_modules');

export const paths = {
  ui: resolve(here, 'ui'),
  shared: resolve(here, 'shared'),
  logo: resolve(here, bundled ? 'assets/logo.svg' : '../assets/logo.svg'),
  wasm(name) {
    if (bundled) return resolve(here, 'wasm', name);
    return name === 'web-tree-sitter.wasm'
      ? resolve(packages, 'web-tree-sitter', name)
      : resolve(packages, '@vscode/tree-sitter-wasm/wasm', name);
  },
};
