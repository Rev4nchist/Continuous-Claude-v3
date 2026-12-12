// stamp-keep (card prepr-stamp-disjoint-merge): a pre-pr stamp, the review pick and the Land tap of a card survive a merge of fork/main when the merged
// main commits touch none of the card's files, no control file and no gate the stamp ran. Any other case voids, as before.
//
// Two entries:
//   stampKeep({ stamp, head, cwd, bodySha })  the read-only predicate. { ok: true, ... } or { ok: false, why }.
//   carryFromCwd({ cwd })                     the ONLY writer. It takes the folder and nothing else (aegis 12-12): it reads the new head from HEAD, the old head and the
//                                             branch from the stamp file, and the PR key from GitHub. It runs the predicate itself. No head, key, stamp or verdict comes from a caller.
// `deps` is a test seam (findPr, rootOfScript, beforeWrite, crashAfter, lockWaitMs). The CLI never passes it, and decision-gate refuses a code run that imports this file.
//
// Order of work (aegis, critic): git work first (no import yet), the deny floor before any import of repo code, then the gate table of THIS checkout, then the locks.
// The write: stamp lock, then one store update() holding the re-check, the log line and the row move, then the stamp by tmp file and rename.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { withLock } from './file-lock.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_ROOT = path.resolve(HERE, '..', '..', '..');
const STAMP_REL = '.claude/cache/pre-pr/stamp.json';
const STAMP_MAX_AGE_MS = 24 * 3600 * 1000;
const MAX_MERGES = 10;
const HEX40 = /^[0-9a-f]{40}$/;
const GH_REPO = 'Rev4nchist/Continuous-Claude-v3';

/** The deny floor that does not come from the config. A path in M that matches voids the carry. */
const FLOOR_FIXED = [
  '.claude/hooks/dist/**', '.github/workflows/**', '**/package.json', '**/package-lock.json', '**/pnpm-lock.yaml', '**/yarn.lock', '**/bun.lock', '**/bun.lockb',
  '**/tsconfig*', '**/vitest.config.*',
  'review-router.config.json',
  'scripts/github/lib/decisions.mjs', '.claude/hooks/src/decision-gate.ts', '.claude/hooks/src/shared/standing-open.ts', '.claude/hooks/src/shared/decisions-store.ts',
  'scripts/coordination/v710-check.mjs', 'scripts/coordination/seat-facts.mjs', 'scripts/github/lib/stamp-keep.mjs', 'scripts/github/stamp-keep*.mjs', 'scripts/github/lib/file-lock.mjs',
  'scripts/github/ship-ask.mjs', 'scripts/github/land-decision.mjs', 'scripts/github/pr-checkpoint.mjs', 'scripts/github/pre-pr.mjs',
  'scripts/github/test-scripts.list', // read by pre-pr.mjs on import; it sets the args of the test-scripts gate (aegis 2)
];
const CONTEXT_BUDGET_INPUT = /^\.claude\/(?:rules-src|templates)\/|(?:^|\/)CLAUDE\.md$/;

// `**/` also matches no folder at all (a root package.json); `**` matches any run of characters; `*` stays inside one folder name.
// Case-insensitive: a Windows checkout ignores case, so `Scripts/Github/Pre-pr.mjs` is the floor file `scripts/github/pre-pr.mjs` (aegis 4).
const globRe = (glob) => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\u0001').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0001/g, '(?:.*/)?').replace(/\u0000/g, '.*')}$`, 'i');
const globHit = (globs, file) => globs.find((g) => globRe(g).test(file)) ?? null;

function makeGit(cwd) {
  return (args, { okStatus = [0], input } = {}) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024, input });
    if (r.error || !okStatus.includes(r.status)) return { ok: false, status: r.status, stdout: r.stdout ?? '', err: String(r.stderr || r.error?.message || '').split('\n')[0] };
    return { ok: true, status: r.status, stdout: r.stdout };
  };
}
const real = (p) => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
const sameDir = (a, b) => (process.platform === 'win32' ? real(a).toLowerCase() === real(b).toLowerCase() : real(a) === real(b));
const names = (out) => out.split('\0').filter(Boolean);
const no = (why) => ({ ok: false, why });

/** The files a module imports by a relative specifier, read from a git revision (no checkout, nothing is run). One level of text parsing, followed to a closure. */
const CODE_FILE = /\.(?:mjs|js|cjs|ts|tsx|mts|cts)$/;
const SPEC_RE = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"`])(\.{1,2}\/[^'"`\n]+)\1/g;
const DYNAMIC_RE = /\b(?:import|require)\s*\(\s*(?!['"])|\bcreateRequire\b/;
/**
 * The files a closure reaches: { files, unresolved, dynamic, truncated }. A relative specifier that no file answers, a read that fails and a cut at the limit are all
 * reported (the caller voids on them: a closure that silently misses a module would fail open). `dynamic` lists the files with an import or require whose argument is not a string.
 * Data targets (.json) join the set but are not read.
 */
function importClosure(git, rev, entries, limit = 400) {
  const files = new Set();
  const out = { files, unresolved: [], dynamic: [], truncated: false };
  const queue = [...entries];
  while (queue.length) {
    const file = queue.shift();
    if (files.has(file)) continue;
    if (files.size >= limit) { out.truncated = true; break; }
    files.add(file);
    if (!CODE_FILE.test(file)) continue;
    const shown = git(['show', `${rev}:${file}`]);
    if (!shown.ok) { out.unresolved.push(`${file} (cannot be read)`); continue; }
    // Comments that start a line (// and a block that opens at a line start) are text, not code: they may quote `from './x'`. A comment after code on the same line stays in the scan,
    // so no code is hidden by a `//` inside a string.
    const text = shown.stdout.replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, '').replace(/^[ \t]*\/\/.*$/gm, '');
    if (DYNAMIC_RE.test(text)) out.dynamic.push(file);
    for (const m of text.matchAll(SPEC_RE)) {
      const spec = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[2]));
      const stem = spec.replace(/\.(?:m?js|cjs)$/, '');
      const hit = [spec, `${stem}.ts`, `${stem}.tsx`, `${stem}.mjs`, `${stem}.js`, `${stem}.cjs`, `${spec}.mjs`, `${spec}.ts`, `${spec}.js`, `${spec}.cjs`, `${spec}.json`, `${spec}/index.mjs`, `${spec}/index.js`, `${spec}/index.ts`]
        .find((c) => git(['cat-file', '-e', `${rev}:${c}`]).ok);
      if (hit) queue.push(hit); else out.unresolved.push(`${file}: ${m[2]}`);
    }
  }
  return out;
}

export { importClosure, makeGit };

/** The floor globs of the CONFIG AT THE STAMP HEAD (never the merged one): checkpoint.critical, checkpoint.parser, matrix.control_plane. null when unreadable. */
function floorGlobs(git, stampHead) {
  const shown = git(['show', `${stampHead}:review-router.config.json`]);
  if (!shown.ok) return null;
  try {
    const cfg = JSON.parse(shown.stdout);
    const lists = [cfg?.checkpoint?.critical, cfg?.checkpoint?.parser, cfg?.matrix?.control_plane];
    if (!lists.every(Array.isArray)) return null;
    return [...new Set([...lists.flat().filter((g) => typeof g === 'string' && g), ...FLOOR_FIXED])];
  } catch { return null; }
}

/** The merges from the stamp head to the head, newest first. { chain } or { why }. The first-parent chain must be merges of two parents only. */
function mergeChain(git, stampHead, head) {
  const chain = [];
  let cur = head;
  while (cur !== stampHead) {
    const r = git(['rev-list', '--parents', '-n', '1', cur]);
    const parents = r.ok ? r.stdout.trim().split(/\s+/).slice(1) : [];
    if (parents.length !== 2) return { why: `shape: ${cur.slice(0, 8)} is not a merge of two parents: a commit between the stamp head and the head voids the stamp` };
    chain.push({ commit: cur, first: parents[0], second: parents[1] });
    if (chain.length > MAX_MERGES) return { why: `shape: more than ${MAX_MERGES} merges since the stamp head` };
    cur = parents[0];
  }
  return { chain };
}

/** The sha of fork main on the REMOTE (never the local ref: `git fetch fork x:refs/remotes/fork/main` repoints it). */
function remoteMain(git) {
  const r = git(['ls-remote', 'fork', 'refs/heads/main']);
  const sha = r.ok ? r.stdout.trim().split(/\s+/)[0] : '';
  return HEX40.test(sha) ? sha : null;
}

/** The sha of main as GitHub reports it (REST). GH_HOST and GIT_CONFIG_* are dropped from the environment. null when it cannot be read. `ghMain` is a test seam. */
async function ghMainReal() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'GH_HOST' && !k.startsWith('GIT_CONFIG')));
  const r = spawnSync('gh', ['api', `repos/${GH_REPO}/git/ref/heads/main`, '--jq', '.object.sha'], { encoding: 'utf8', windowsHide: true, timeout: 30_000, env });
  const sha = r.status === 0 ? String(r.stdout).trim() : '';
  return HEX40.test(sha) ? sha : null;
}

/**
 * stampKeep({ stamp, head, cwd, bodySha, rootOfScript?, gatesFor?, ghMain? }) -> { ok: true, mainSha, merges, noop? } | { ok: false, why }. Reads only.
 * `rootOfScript` must be the top level of `cwd`: the gate table that runs is the one of the folder the verdict is for. `gatesFor` is a test seam.
 */
export async function stampKeep({ stamp, head, cwd, bodySha, rootOfScript = SCRIPT_ROOT, gatesFor: gatesOverride = null, ghMain = ghMainReal, now = Date.now() }) {
  const git = makeGit(cwd);
  if (!stamp || !HEX40.test(String(stamp.head)) || typeof stamp.branch !== 'string' || !HEX40.test(String(head))) return no('the stamp has no head or branch, or the head is not 40 hex');
  if (!HEX40.test(String(stamp.base_commit))) return no('the stamp has no base_commit');
  const top = git(['rev-parse', '--show-toplevel']);
  if (!top.ok) return no('not a git checkout');
  if (!sameDir(top.stdout.trim(), rootOfScript)) return no(`the script runs from another checkout than the folder given (root ${rootOfScript} is not ${top.stdout.trim()})`);
  const dirty = git(['status', '--porcelain', '--untracked-files=no']);
  if (!dirty.ok) return no('git status failed');
  if (dirty.stdout.trim() !== '') return no('the folder has uncommitted changes to tracked files (dirty tree): the gate table would run uncommitted code');
  if (!git(['cat-file', '-e', `${stamp.base_commit}^{commit}`]).ok) return no('the stamp base_commit is not in this checkout');
  if (git(['branch', '--show-current']).stdout.trim() !== stamp.branch) return no(`the stamp is for branch ${stamp.branch}, not the current branch`);
  if (!(now - Date.parse(stamp.at) <= STAMP_MAX_AGE_MS)) return no('the stamp is older than 24 hours');
  if (typeof bodySha === 'string' && bodySha !== stamp.body_sha256) return no('the body hash changed since the stamp');
  // PASS, NOTE and SKIP rows are what a good stamp holds (a skipped CodeRabbit run is a SKIP row). Anything else, a FAIL above all, voids.
  const bad = (stamp.results ?? []).find((r) => !['PASS', 'NOTE', 'SKIP'].includes(r?.status));
  if (bad) return no(`the stamp holds a result row that is not PASS (${bad.step}: ${bad.status})`);
  // A stamp that skipped the CLI review by a flag needs a cli-skip tap at its head (pre-pr-gate). That tap is never carried (seat ruling 2): the carry would report ok and the open would still be denied.
  if (stamp.cr_skipped === true && stamp.cr_skip_reason === 'flag') return no('flag skip: the cli-skip tap is bound to the old head and is not carried (run pre-pr again)');
  const cardHead = HEX40.test(String(stamp.card_head)) ? stamp.card_head : stamp.head; // the first stamped head: a second carry must not count main's files of the first merge as card files
  if (head === stamp.head) return { ok: true, noop: true, merges: 0 };
  if (git(['merge-base', '--is-ancestor', stamp.head, head], { okStatus: [0, 1] }).status !== 0) return no('the stamp head is not an ancestor of the head (a rewound branch, or a head ahead of this one)');

  // 1. shape, then the remote main, then the merge tree of every merge
  const walk = mergeChain(git, stamp.head, head);
  if (walk.why) return no(walk.why);
  const mainSha = remoteMain(git);
  if (!mainSha) return no('fork main could not be read with ls-remote');
  // The remote `fork` is git config the model can change (remote.fork.url, insteadOf): ask GitHub itself and demand the same sha (aegis 1).
  const trusted = await ghMain({ cwd });
  if (!trusted || trusted !== mainSha) return no(`fork main by ls-remote (${mainSha.slice(0, 8)}) is not the main that GitHub reports (${trusted ? trusted.slice(0, 8) : 'unreadable'}): the remote url may be changed, or main moved; run again`);
  if (!git(['cat-file', '-e', `${mainSha}^{commit}`]).ok) return no('fork main (ls-remote) is not in this checkout: fetch fork main first');
  for (const m of walk.chain) {
    if (git(['merge-base', '--is-ancestor', m.second, mainSha], { okStatus: [0, 1] }).status !== 0) return no(`shape: the second parent ${m.second.slice(0, 8)} of merge ${m.commit.slice(0, 8)} is not an ancestor of fork/main on the remote (ls-remote)`);
    const tree = git(['merge-tree', '--write-tree', m.first, m.second], { okStatus: [0, 1] });
    const own = git(['rev-parse', `${m.commit}^{tree}`]);
    if (!tree.ok || tree.status !== 0 || tree.stdout.split('\n')[0].trim() !== own.stdout.trim()) return no(`merge ${m.commit.slice(0, 8)} holds a hand edit that neither parent has (merge-tree differs from the merge tree)`);
  }

  // 2. the name sets, from git plumbing, before any import
  const mDiff = git(['diff', '--name-only', '--no-renames', '-z', stamp.head, head]);
  if (cardHead !== stamp.head && git(['merge-base', '--is-ancestor', cardHead, stamp.head], { okStatus: [0, 1] }).status !== 0) return no('the stamp card_head is not an ancestor of the stamp head');
  const cDiff = git(['diff', '--name-only', '--no-renames', '-z', stamp.base_commit, cardHead]);
  if (!mDiff.ok || !cDiff.ok) return no('git diff failed: the name sets cannot be read');
  const M = names(mDiff.stdout);
  const C = names(cDiff.stdout);
  const cardSet = new Set(C.map((f) => f.toLowerCase())); // a Windows checkout ignores case
  const touched = M.filter((f) => cardSet.has(f.toLowerCase()));
  if (touched.length) return no(`main touches a card file: ${touched.slice(0, 5).join(', ')}`);

  // 3. the deny floor, read at the stamp head, before any import of repo code
  const globs = floorGlobs(git, stamp.head);
  if (!globs) return no('deny floor: review-router.config.json could not be read at the stamp head');
  for (const f of M) {
    const hit = globHit(globs, f);
    if (hit) return no(`deny floor: ${f} matches ${hit}`);
    if (CONTEXT_BUDGET_INPUT.test(f)) return no(`context-budget input changed: ${f}`);
  }
  // main must not change a module that pre-pr.mjs loads, or one that a card file imports (an import runs or feeds the card's code)
  const gateClosure = importClosure(git, stamp.head, ['scripts/github/pre-pr.mjs']);
  const cardClosure = importClosure(git, head, C);
  // A closure that cannot be read in full fails open, so each gap voids: a cut at the limit, a specifier no file answers, a file that cannot be read, and (for the card)
  // an import whose argument is not a string. pre-pr.mjs and its libs may load code by a computed name: that is allowed there, and the floor above covers its own files.
  if (gateClosure.truncated || cardClosure.truncated) return no('import closure: too many modules to read (cut at the limit); run pre-pr again');
  const gap = [...gateClosure.unresolved, ...cardClosure.unresolved][0];
  if (gap) return no(`import closure: ${gap} cannot be resolved; run pre-pr again`);
  if (cardClosure.dynamic.length) return no(`import closure: ${cardClosure.dynamic[0]} loads code by a computed name; run pre-pr again`);
  const reached = new Set([...gateClosure.files, ...cardClosure.files].map((f) => f.toLowerCase()));
  const dep = M.find((f) => reached.has(f.toLowerCase()));
  if (dep) return no(`import closure: ${dep} is imported by pre-pr.mjs or by a card file`);

  // 4. the gates: the table of THIS checkout (clean tree, same root, floor passed)
  // The table is the one of the checkout this file lives in (SCRIPT_ROOT). The root check above proved it is the folder's own checkout; a test passes another rootOfScript.
  const pre = await import(pathToFileURL(path.join(SCRIPT_ROOT, 'scripts', 'github', 'pre-pr.mjs')).href).catch(() => null);
  const gf = gatesOverride ?? pre?.gatesFor;
  if (typeof gf !== 'function') return no('the gate table could not be loaded');
  const externals = typeof pre?.buildInputExternals === 'function' ? pre.buildInputExternals(top.stdout.trim()) : [];
  const always = new Set((pre?.ALWAYS_GATES ?? []).map((g) => g.id));
  const ran = new Set((stamp.results ?? []).map((r) => /^gate:(.+)$/.exec(String(r?.step))?.[1]).filter(Boolean));
  const fromMain = gf(M, externals, null).filter((g) => !always.has(g.id) && (g.scope ?? 'tree') === 'tree' && ran.has(g.id));
  if (fromMain.length) return no(`main selects a gate the stamp ran: ${fromMain.map((g) => g.id).join(', ')}`);
  const fromCard = gf(C, externals, null).filter((g) => !always.has(g.id) && !ran.has(g.id));
  if (fromCard.length) return no(`the gate table now covers a card file with a gate the stamp did not run: ${fromCard.map((g) => g.id).join(', ')}`);
  return { ok: true, mainSha, merges: walk.chain.length };
}

// ---- the carry ----

const stampFileOf = (top) => path.join(top, ...STAMP_REL.split('/'));

/** The open PR of a branch: { key, headSha } or null. The real one asks GitHub (REST, never gh pr). */
async function findPrReal({ branch }) {
  const { prKeyOf } = await import('./decisions.mjs');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'GH_HOST' && !k.startsWith('GIT_CONFIG')));
  const r = spawnSync('gh', ['api', `repos/${GH_REPO}/pulls?state=open&head=${encodeURIComponent(`${GH_REPO.split('/')[0]}:${branch}`)}`], { encoding: 'utf8', windowsHide: true, timeout: 30_000, env });
  if (r.status !== 0) return null;
  try {
    // The query is a filter, not a proof: the answer must name this branch of this repo (a branch name may hold # or &).
    const list = JSON.parse(r.stdout).filter((p) => p?.head?.ref === branch && p?.head?.repo?.full_name === GH_REPO);
    return list.length === 1 ? { key: prKeyOf(list[0].number), headSha: String(list[0].head?.sha ?? '').toLowerCase() } : null;
  } catch { return null; }
}

/** carryFromCwd({ cwd, deps? }) -> { ok: true, carried: [steps], noop? } | { ok: false, why }. Takes the folder only. */
export async function carryFromCwd({ cwd, deps = {} }) {
  const rootOfScript = deps.rootOfScript ?? SCRIPT_ROOT;
  const git = makeGit(cwd);
  const top = git(['rev-parse', '--show-toplevel']);
  if (!top.ok) return no('not a git checkout');
  const stampFile = stampFileOf(top.stdout.trim());
  let text;
  try { text = readFileSync(stampFile, 'utf8'); } catch { return no('no stamp file to carry'); }
  let stamp;
  try { stamp = JSON.parse(text); } catch { return no('the stamp file does not parse'); }
  const head = git(['rev-parse', 'HEAD']).stdout.trim().toLowerCase();
  // No bodySha here: the carry has no PR body to hash, and a hash of the stamp against itself proves nothing. The body is checked where it is read, in pre-pr-gate.ts (it compares the PR body with the stamp body_sha256).
  const verdict = await stampKeep({ stamp, head, cwd, rootOfScript, ghMain: deps.ghMain ?? ghMainReal });
  if (!verdict.ok) return verdict;
  if (verdict.noop) return { ok: true, noop: true, carried: [] };

  const pr = await (deps.findPr ?? findPrReal)({ cwd, branch: stamp.branch });
  if (!pr?.key) return no('no open PR for the branch: the carry needs the PR key');
  const prHead = String(pr.headSha ?? '').toLowerCase();
  if (prHead !== stamp.head && prHead !== head) return no(`the PR head ${prHead.slice(0, 8)} is neither the stamp head nor the head`);

  deps.beforeWrite?.();
  const dec = await import('./decisions.mjs');
  const locked = withLock(stampFile, { lockWaitMs: deps.lockWaitMs ?? 5000 }, () => {
    let again;
    try { again = readFileSync(stampFile, 'utf8'); } catch { return no('the stamp changed between the check and the write (gone)'); }
    if (again !== text || git(['rev-parse', 'HEAD']).stdout.trim().toLowerCase() !== head) return no('the stamp or HEAD changed between the check and the write');
    const moved = dec.decisionCarry({ key: pr.key, fromHead: stamp.head, toHead: head, cwd, verdict: { merges: verdict.merges, mainSha: verdict.mainSha } });
    if (!moved.ok) return no(`the store refused the carry: ${moved.reason}`);
    if (deps.crashAfter === 'store') return no('stopped after the store update (test)');
    const next = { ...stamp, head, card_head: stamp.card_head ?? stamp.head, kept_from: stamp.kept_from ?? stamp.head, kept_via: 'stamp-keep' };
    const tmp = `${stampFile}.${process.pid}.tmp`;
    mkdirSync(path.dirname(stampFile), { recursive: true });
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(tmp, stampFile);
    return { ok: true, carried: moved.carried };
  });
  return locked?.ok === false && locked.reason === 'lock' ? no('the stamp lock is held by another process (lock)') : locked;
}
