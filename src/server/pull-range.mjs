import { commitOid, git } from './git.mjs';
import { ReaderError } from './workspace.mjs';

export const revisionMissing = () => new ReaderError('revision_missing', 'The revision could not be read.');
const isOid = (value) => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value);

export async function pullRange(root, { number, title, target, head }, fetchMissing) {
  if (!isOid(target) || !isOid(head)) throw revisionMissing();
  const missingHead = !await commitOid(root, head);
  const missingTarget = !await commitOid(root, target);
  if (missingHead || missingTarget) {
    try { await fetchMissing({ head: missingHead ? head : null, target: missingTarget ? target : null }); }
    catch { throw revisionMissing(); }
  }
  const base = await git(root, ['merge-base', target, head]).then((value) => value.trim(), () => null);
  if (!base) throw revisionMissing();
  return { kind: 'pr', number, title, base, head };
}
