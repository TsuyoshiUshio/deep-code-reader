import { execFileSync } from 'node:child_process';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { paths } from './src/paths.mjs';
import { languages } from './src/server/languages.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const target = 'extensions/deep-code-reader';
const output = new Map();
const collect = async (dir, prefix) => {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name), key = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) await collect(file, key);
    else if (entry.isFile()) output.set(key, await readFile(file));
  }
};
const { outputFiles, metafile } = await build({
  absWorkingDir: root,
  entryPoints: ['src/extension.mjs'],
  outfile: `${target}/extension.mjs`,
  bundle: true, format: 'esm', platform: 'node', target: 'node22',
  external: ['@microsoft/copilot-sdk/extension'],
  define: { DCR_BUNDLED: 'true' },
  minify: true, metafile: true, write: false,
});
output.set('extension.mjs', Buffer.from(outputFiles[0].contents));
output.set('extension.json', await readFile(path.join(root, 'src/extension.json')));
output.set('assets/logo.svg', await readFile(paths.logo));
await collect(paths.shared, 'shared');
try { await collect(paths.ui, 'ui'); } catch (error) {
  if (error.code !== 'ENOENT' || error.path !== paths.ui) throw error;
  output.set('ui/index.html', Buffer.from('<!doctype html><meta charset="utf-8"><title>Deep Code Reader</title><p>Build again once the reader UI is available.</p>\n'));
}
const grammars = new Set(languages.map(({ grammar }) => grammar).filter(Boolean));
const binaries = ['web-tree-sitter.wasm', ...[...grammars].map((grammar) => `tree-sitter-${grammar}.wasm`)];
for (const file of binaries) output.set(`wasm/${file}`, await readFile(paths.wasm(file)));

const packages = new Set(['@vscode/tree-sitter-wasm']);
for (const file of Object.keys(metafile.inputs)) {
  const match = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(file.replaceAll('\\', '/'));
  if (match) packages.add(match[1]);
}
const notices = [];
for (const pkg of [...packages].sort()) {
  const directory = path.join(root, 'node_modules', pkg);
  const { version, license } = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
  const names = (await readdir(directory)).filter((name) => /^(?:licen[cs]e|notice|third[-_ ]party[-_ ]notices)(?:\.|$)/i.test(name)).sort();
  if (!names.length) throw new Error(`Missing license file for ${pkg}`);
  const terms = await Promise.all(names.map((name) => readFile(path.join(directory, name), 'utf8')));
  notices.push(`${pkg} ${version} (${license})\n\n${terms.map((term) => term.trim()).join('\n\n')}`);
}
output.set('THIRD_PARTY_NOTICES', Buffer.from(notices.join('\n\n---\n\n') + '\n'));

if (process.argv.includes('--check')) {
  const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 64 * 1024 * 1024 });
  const tracked = git('ls-tree', '-rz', '--name-only', 'HEAD', '--', target).toString()
    .split('\0').filter(Boolean).map((name) => name.slice(target.length + 1));
  const changed = [...new Set([...output.keys(), ...tracked])].filter((file) =>
    !output.has(file) || !tracked.includes(file) || !output.get(file).equals(git('show', `HEAD:${target}/${file}`)));
  if (changed.length) {
    console.error(`Committed build output is stale (${changed.length} files). Run npm run build and commit ${target}.`);
    process.exitCode = 1;
  } else console.log('Committed build output is current.');
} else {
  const folder = path.join(root, target);
  await rm(folder, { recursive: true, force: true });
  for (const [name, data] of output) {
    const file = path.join(folder, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }
  console.log(`Built ${target} (${output.size} files).`);
}
