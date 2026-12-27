import path from 'node:path';
import * as rules from './syntax-rules.mjs';

const js = (grammar) => ({ grammar, family: 'javascript', rules: rules.javascript });
const graph = (grammar, rules) => ({ grammar, family: grammar, rules });

export const languages = [
  ['javascript', 'JavaScript', '.js .mjs .cjs', () => import('@shikijs/langs/javascript'), js('javascript')],
  ['jsx', 'JSX', '.jsx', () => import('@shikijs/langs/jsx'), js('javascript')],
  ['typescript', 'TypeScript', '.ts .mts .cts', () => import('@shikijs/langs/typescript'), js('typescript')],
  ['tsx', 'TSX', '.tsx', () => import('@shikijs/langs/tsx'), js('tsx')],
  ['python', 'Python', '.py .pyi', () => import('@shikijs/langs/python'), graph('python', rules.python)],
  ['csharp', 'C#', '.cs', () => import('@shikijs/langs/csharp'), graph('c-sharp', rules.csharp)],
  ['bash', 'Bash', '.sh .bash .zsh .bashrc .zshrc', () => import('@shikijs/langs/bash'), graph('bash', rules.bash)],
  ['powershell', 'PowerShell', '.ps1 .psm1 .psd1', () => import('@shikijs/langs/powershell'), graph('powershell', rules.powershell)],
  ['go', 'Go', '.go', () => import('@shikijs/langs/go'), graph('go', rules.go)],
  ['java', 'Java', '.java', () => import('@shikijs/langs/java'), graph('java', rules.java)],
  ['json', 'JSON', '.json', () => import('@shikijs/langs/json')],
  ['jsonc', 'JSON with comments', '.jsonc tsconfig.json jsconfig.json', () => import('@shikijs/langs/jsonc')],
  ['yaml', 'YAML', '.yml .yaml', () => import('@shikijs/langs/yaml')],
  ['hcl', 'HCL', '.hcl', () => import('@shikijs/langs/hcl')],
  ['terraform', 'Terraform', '.tf .tfvars', () => import('@shikijs/langs/terraform')],
  ['bicep', 'Bicep', '.bicep .bicepparam', () => import('@shikijs/langs/bicep')],
  ['markdown', 'Markdown', '.md .markdown', () => import('@shikijs/langs/markdown')],
  ['html', 'HTML', '.html .htm', () => import('@shikijs/langs/html')],
  ['css', 'CSS', '.css', () => import('@shikijs/langs/css')],
  ['xml', 'XML', '.xml .csproj .fsproj .vbproj .props .targets .svg .xaml .config', () => import('@shikijs/langs/xml')],
  ['dockerfile', 'Dockerfile', 'dockerfile containerfile .dockerfile', () => import('@shikijs/langs/dockerfile')],
  ['rust', 'Rust', '.rs', () => import('@shikijs/langs/rust')],
  ['ruby', 'Ruby', '.rb gemfile rakefile', () => import('@shikijs/langs/ruby')],
  ['php', 'PHP', '.php .phtml', () => import('@shikijs/langs/php')],
  ['sql', 'SQL', '.sql', () => import('@shikijs/langs/sql')],
  ['toml', 'TOML', '.toml', () => import('@shikijs/langs/toml')],
  ['ini', 'INI', '.ini .editorconfig .gitconfig', () => import('@shikijs/langs/ini')],
].map(([id, label, keys, load, parser]) => ({ id, label, keys: keys.split(' '), load, ...parser }));

const byKey = new Map(languages.flatMap((language) => language.keys.map((key) => [key, language])));
const plain = { id: 'text', label: 'Plain text' };

export function languageFor(file) {
  const name = path.posix.basename(file).toLowerCase();
  return byKey.get(name) ?? byKey.get(path.posix.extname(name)) ??
    (/^(?:dockerfile|containerfile)\./.test(name) ? byKey.get('dockerfile') : plain);
}
