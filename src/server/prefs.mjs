import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

/** @type {import('../contract.js').Prefs} */
const defaults = { lang: null, sidebarPinned: true, sidebarWidth: 280, askMinimized: false };
const queues = new Map();

function merge(before, patch) {
  return {
    lang: [null, 'en', 'ja'].includes(patch?.lang) ? patch.lang : before.lang,
    sidebarPinned: typeof patch?.sidebarPinned === 'boolean' ? patch.sidebarPinned : before.sidebarPinned,
    sidebarWidth: Number.isFinite(patch?.sidebarWidth) ? Math.max(180, Math.min(560, Math.round(patch.sidebarWidth))) : before.sidebarWidth,
    askMinimized: typeof patch?.askMinimized === 'boolean' ? patch.askMinimized : before.askMinimized,
  };
}

export function createPrefs() {
  const folder = path.resolve(process.env.COPILOT_HOME || path.join(homedir(), '.copilot'), 'extensions/deep-code-reader/artifacts');
  const file = path.join(folder, 'prefs.json');
  const get = async () => {
    try { return merge(defaults, JSON.parse(await readFile(file, 'utf8'))); } catch { return { ...defaults }; }
  };
  return {
    get,
    update(patch) {
      const result = (queues.get(file) ?? Promise.resolve()).catch(() => {}).then(async () => {
        const prefs = merge(await get(), patch);
        await mkdir(folder, { recursive: true });
        const temp = path.join(folder, `prefs-${randomUUID()}.tmp`);
        try {
          await writeFile(temp, JSON.stringify(prefs) + '\n', { mode: 0o600, flag: 'wx' });
          await rename(temp, file);
        } finally {
          await rm(temp, { force: true });
        }
        return prefs;
      });
      queues.set(file, result);
      const clean = () => { if (queues.get(file) === result) queues.delete(file); };
      result.then(clean, clean);
      return result;
    },
  };
}
