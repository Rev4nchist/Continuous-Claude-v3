// The pre-send scrub (card bg-api-seam). It runs on the exact bytes that would leave the machine and it only refuses: it never masks.
// Order: declared paths (excluded trees, answer-key paths), listed ids, secrets. Every error refuses.
// Limit: the path filters see only the paths a caller declares in `paths`. The id and secret scans see the whole body.
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { readIdList as readBoardIds, countListed, readerView } from '../coordination/board-mask.mjs';
import { TREE_EXCLUDES } from '../github/cursor-review.mjs';
import { answerKeyCheck, slashLower } from '../github/lib/answer-paths.mjs';

// Worktrees hold their own copies of every excluded folder, so the whole tree is out.
const EXCLUDED = [...TREE_EXCLUDES, '.claude/worktrees', 'docs/self-improvement/audits', '.sync-quarantine'].map(slashLower);
// Files that hold secrets by their name, at any depth.
const SECRET_FILES = /(^|\/)(\.env[^/]*|\.credentials\.json)(\/|$)/;

const SECRETS = [
  /sk-ant-[A-Za-z0-9_-]{8,}/, /\bsk-[A-Za-z0-9_-]{20,}/, /\bgh[pousr]_[A-Za-z0-9]{20,}/, /\bgithub_pat_[A-Za-z0-9_]{20,}/, /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bxox[abposr]-[A-Za-z0-9-]{10,}/, /\bAIza[A-Za-z0-9_-]{30,}/, /\bnpg_[A-Za-z0-9]{8,}/,
  /\bntn_[A-Za-z0-9]{20,}/, /\bsk_live_[A-Za-z0-9]{16,}/, /\bxai-[A-Za-z0-9]{20,}/, /\blin_api_[A-Za-z0-9]{20,}/, /\bsntrys_[A-Za-z0-9_=-]{20,}/,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@"']+:[^\s/@"']{3,}@/i, /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
];

const excluded = (rel) => SECRET_FILES.test(rel) || EXCLUDED.some((e) => rel === e || rel.startsWith(`${e}/`));
const outside = (rel) => rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);

/** The paths relative to the root, as given and after realpath. Throws a reason string for a path the filters cannot accept. */
function relativeNames(rootReal, root, given) {
  const abs = path.resolve(root, given);
  let real;
  try { real = realpathSync.native(abs); } catch { throw 'a declared path cannot be resolved'; }
  const names = [path.relative(rootReal, real)];
  if (outside(names[0])) throw 'a declared path is outside the root';
  const asGiven = path.relative(root, abs);
  if (!outside(asGiven)) names.push(asGiven);
  return names.map(slashLower);
}

function pathProblem(root, paths) {
  if (!Array.isArray(paths)) return 'the caller must declare its paths ([] for none)';
  if (paths.length === 0) return null;
  try {
    const rootReal = realpathSync.native(root);
    const names = paths.flatMap((p) => relativeNames(rootReal, root, p));
    if (names.some(excluded)) return 'a declared path is in an excluded tree';
    return answerKeyCheck({ root: rootReal, paths: names }) ? 'the answer-key check did not pass' : null;
  } catch (err) {
    return typeof err === 'string' ? err : 'the path filter failed';
  }
}

/** Every string in a value, decoded: a JSON escape such as \f must not join a listed id to the letter before it. */
function stringsOf(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { out.push(k); stringsOf(v, out); }
  return out;
}

function idProblem(root, text, readIdList) {
  try {
    return countListed(text, readIdList(root)) > 0 ? 'the body holds a listed id' : null;
  } catch (err) {
    return `the id list cannot be used (${err?.kind ?? 'error'})`;
  }
}

/** null when the body may leave the machine, else the reason (it never holds body text). */
export function scrub({ body, bytes, paths, root, readIdList = readBoardIds }) {
  const raw = `${bytes}\n${stringsOf(body).join('\n')}`;
  // The reader's view too: wide forms folded, invisible marks removed, space runs joined.
  const text = `${raw}\n${readerView(raw)}`;
  return pathProblem(root, paths)
    ?? idProblem(root, text, readIdList)
    ?? (SECRETS.some((re) => re.test(text)) ? 'the body holds a secret-shaped string' : null);
}
