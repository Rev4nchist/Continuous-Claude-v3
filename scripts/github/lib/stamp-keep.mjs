// stamp-keep (card prepr-stamp-disjoint-merge): a pre-pr stamp, the review pick and the Land tap of a card survive a merge of fork/main when the merged main commits touch none of the
// card's files, no control file and no gate the stamp ran. Any other case voids, as before.
//
// Two entries, both SYNCHRONOUS:
//   stampKeep({ stamp, head, cwd, ... })   the predicate. { ok: true, ... } or { ok: false, why }. Reads only.
//                                          Network mode (no `mainSha`): it reads fork main with ls-remote and from GitHub and demands the local ref agrees.
//                                          Local mode (`mainSha` given, the pre-read of network mode): it reads no network; the local fork/main ref must still equal that sha.
//   carryFromCwd({ cwd })                  the ONLY writer of the stamp. It takes the folder and nothing else. It reads the new head from HEAD, the old head and the branch from the
//                                          stamp, and the PR from GitHub, all BEFORE any lock (seat ruling: no network inside the decision store lock). Then, under the stamp lock, it calls
//                                          decisionCarry (decisions.mjs). Inside the locks it runs only LOCAL re-checks (HEAD, branch, no replace ref, the local fork/main ref, the void marker),
//                                          never the network, then moves the rows and the stamp. A stamp write that fails puts the rows back at the old head.
// Every git read goes through stamp-keep-git.mjs: replace objects off, no GIT_* variable, refusal on grafts or refs/replace (counsel T1).
// `deps` of carryFromCwd and setTestSeams are test seams. The CLI never passes them; setTestSeams does nothing outside `node --test`.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withLock } from './file-lock.mjs';
import { makeGit, replaceRefusal } from './stamp-keep-git.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_ROOT = path.resolve(HERE, '..', '..', '..');
export const STAMP_REL = '.claude/cache/pre-pr/stamp.json';
export const STAMP_MAX_AGE_MS = 24 * 3600 * 1000; // decisions.mjs reads the same limit again inside the locks
const FUTURE_SLACK_MS = 5 * 60 * 1000; // the same slack as pre-pr-gate.ts
const MAX_MERGES = 10;
const PREDICATE_DEADLINE_MS = 120_000; // the heavy read-only predicate runs BEFORE any lock; past the deadline the carry refuses
const HEX40 = /^[0-9a-f]{40}$/;
const GH_REPO = 'Rev4nchist/Continuous-Claude-v3';
const require = createRequire(import.meta.url);

/** The deny floor that does not come from the config. A path in M that matches voids the carry. */
const FLOOR_FIXED = [
  '.claude/hooks/dist/**', '.github/workflows/**', '**/package.json', '**/package-lock.json', '**/pnpm-lock.yaml', '**/yarn.lock', '**/bun.lock', '**/bun.lockb',
  '**/tsconfig*', '**/vitest.config.*',
  'review-router.config.json',
  'scripts/github/lib/decisions.mjs', '.claude/hooks/src/decision-gate.ts', '.claude/hooks/src/shared/standing-open.ts', '.claude/hooks/src/shared/decisions-store.ts',
  '.claude/hooks/src/pre-pr-gate.ts',
  'scripts/coordination/v710-check.mjs', 'scripts/coordination/seat-facts.mjs', 'scripts/github/lib/stamp-keep*.mjs', 'scripts/github/stamp-keep*.mjs', 'scripts/github/lib/file-lock.mjs',
  'scripts/github/ship-ask.mjs', 'scripts/github/land-decision.mjs', 'scripts/github/pr-checkpoint.mjs', 'scripts/github/pre-pr.mjs',
  'scripts/github/lib/live-card.mjs', // the land step reads the card of a tap with it
  'scripts/github/config-stricter.mjs', 'scripts/github/lib/cli-run2.mjs', // they say what the config on main allows, and when a paid run 2 needs no tap
  'scripts/github/test-scripts.list', // read by pre-pr.mjs on import; it sets the args of the test-scripts gate (aegis 2)
];
const CONTEXT_BUDGET_INPUT = /^\.claude\/(?:rules-src|templates)\/|(?:^|\/)CLAUDE\.md$/;

// Case-insensitive: a Windows checkout ignores case, so `Scripts/Github/Pre-pr.mjs` is the floor file `scripts/github/pre-pr.mjs` (aegis 4).
// `**/` also matches no folder at all (a root package.json); `**` matches any run of characters; `*` stays inside one folder name.
const globRe = (glob) => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\u0001').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0001/g, '(?:.*/)?').replace(/\u0000/g, '.*')}$`, 'i');
const globHit = (globs, file) => globs.find((g) => globRe(g).test(file)) ?? null;

const real = (p) => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
const sameDir = (a, b) => (process.platform === 'win32' ? real(a).toLowerCase() === real(b).toLowerCase() : real(a) === real(b));
const names = (out) => out.split('\0').filter(Boolean);
const no = (why) => ({ ok: false, why });
const sha256 = (text) => createHash('sha256').update(String(text ?? '')).digest('hex');

/** Test seam: the checkout that the script runs from. Honored only inside `node --test` (NODE_TEST_CONTEXT is set there). */
let testSeams = {};
export function setTestSeams(seams) { if (process.env.NODE_TEST_CONTEXT) testSeams = seams ?? {}; }
const scriptRoot = () => testSeams.rootOfScript ?? SCRIPT_ROOT;

const CODE_FILE = /\.(?:mjs|js|cjs|ts|tsx|mts|cts)$/;
const SPEC_RE = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"`])(\.{1,2}\/[^'"`\n]+)\1/g;
const DYNAMIC_RE = /\b(?:import|require)\s*\(\s*(?!['"])|\bcreateRequire\b/;
/**
 * The files a closure reaches: { files, unresolved, dynamic, truncated }. A relative specifier that no file answers, a read that fails and a cut at the limit are all
 * reported (the caller voids on them: a closure that silently misses a module would fail open). `dynamic` lists the files with an import or require whose argument is not a string.
 * Data targets (.json) join the set but are not read.
 */
export function importClosure(git, rev, entries, limit = 400) {
  const files = new Set();
  const out = { files, unresolved: [], dynamic: [], truncated: false };
  const queue = [...entries];
  // One ls-tree answers every "does this file exist" question (a cat-file spawn per candidate cost seconds). A tree that cannot be listed leaves every import unresolved: the caller voids.
  const listed = git(['ls-tree', '-r', '--full-tree', '--name-only', '-z', rev]);
  const tree = new Set(listed.ok ? listed.stdout.split('\0').filter(Boolean) : []);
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
        .find((c) => tree.has(c));
      if (hit) queue.push(hit); else out.unresolved.push(`${file}: ${m[2]}`);
    }
  }
  return out;
}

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

/**
 * The proof of a chain of merges from `from` (an ancestor) to `to`: every commit on the first-parent line is a merge of two parents, the second parent of each is an ancestor of
 * the main sha, and the merge tree of the two parents equals the tree of the merge (no hand edit). { chain } or { why }.
 */
function proveChain(git, from, to, mainSha, baseCommit) {
  const chain = [];
  let cur = to;
  while (cur !== from) {
    const r = git(['rev-list', '--parents', '-n', '1', cur]);
    const parents = r.ok ? r.stdout.trim().split(/\s+/).slice(1) : [];
    if (parents.length !== 2) return { why: `shape: ${cur.slice(0, 8)} is not a merge of two parents: a commit between ${from.slice(0, 8)} and ${to.slice(0, 8)} voids the stamp` };
    chain.push({ commit: cur, first: parents[0], second: parents[1] });
    if (chain.length > MAX_MERGES) return { why: `shape: more than ${MAX_MERGES} merges since ${from.slice(0, 8)}` };
    cur = parents[0];
  }
  for (const m of chain) {
    // Counsel E-4: the second parent descends from the fork point of the card (an older side branch of main is not a merge the stamp ever saw).
    if (git(['merge-base', '--is-ancestor', baseCommit, m.second], { okStatus: [0, 1] }).status !== 0) return { why: `shape: the second parent ${m.second.slice(0, 8)} of merge ${m.commit.slice(0, 8)} does not descend from the stamp base_commit` };
    if (git(['merge-base', '--is-ancestor', m.second, mainSha], { okStatus: [0, 1] }).status !== 0) return { why: `shape: the second parent ${m.second.slice(0, 8)} of merge ${m.commit.slice(0, 8)} is not an ancestor of fork/main (${mainSha.slice(0, 8)})` };
    const tree = git(['merge-tree', '--write-tree', m.first, m.second], { okStatus: [0, 1] });
    const own = git(['rev-parse', `${m.commit}^{tree}`]);
    if (!tree.ok || tree.status !== 0 || tree.stdout.split('\n')[0].trim() !== own.stdout.trim()) return { why: `merge ${m.commit.slice(0, 8)} holds a hand edit that neither parent has (merge-tree differs from the merge tree)` };
  }
  return { chain };
}

/** The sha of fork main as the local ref names it (replace objects off). null when the ref is missing. */
export function localForkMain(git) {
  const r = git(['rev-parse', '--verify', '--quiet', 'refs/remotes/fork/main^{commit}']);
  const sha = r.ok ? r.stdout.trim() : '';
  return HEX40.test(sha) ? sha : null;
}

/** The sha of fork main on the REMOTE by ls-remote (never only the local ref: `git fetch fork x:refs/remotes/fork/main` repoints it). */
function lsRemoteMain(git) {
  const r = git(['ls-remote', 'fork', 'refs/heads/main'], { timeoutMs: 30_000 }); // the one network call of the predicate: its own bound
  const sha = r.ok ? r.stdout.trim().split(/\s+/)[0] : '';
  return HEX40.test(sha) ? sha : null;
}

const ghEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'GH_HOST' && !k.startsWith('GIT_')));

/** The sha of main as GitHub reports it (REST). GH_HOST and GIT_* are dropped from the environment. null when it cannot be read. */
function ghMainReal() {
  const r = spawnSync('gh', ['api', `repos/${GH_REPO}/git/ref/heads/main`, '--jq', '.object.sha'], { encoding: 'utf8', windowsHide: true, timeout: 30_000, env: ghEnv() });
  const sha = r.status === 0 ? String(r.stdout).trim() : '';
  return HEX40.test(sha) ? sha : null;
}

/** The void marker next to the stamp: written by a pre-pr run that could not take the stamp lock. { at } or null. */
export function voidMarkerOf(stampFile) {
  try { const m = JSON.parse(readFileSync(`${stampFile}.void`, 'utf8')); return m && typeof m === 'object' && m.void === true ? { at: Date.parse(m.at) } : null; } catch (err) { return err?.code === 'ENOENT' ? null : { at: Number.POSITIVE_INFINITY }; }
}

/**
 * stampKeep({ stamp, head, cwd, bodySha?, mainSha?, rootOfScript?, gatesFor?, ghMain?, now? }) -> { ok: true, mainSha, merges, noop? } | { ok: false, why }. Reads only.
 * `rootOfScript` must be the top level of `cwd`: the gate table that runs is the one of the folder the verdict is for. `gatesFor` and `ghMain` are test seams.
 */
export function stampKeep({ stamp, head, cwd, bodySha, mainSha: preRead, rootOfScript = scriptRoot(), gatesFor: gatesOverride = null, ghMain = ghMainReal, now = Date.now(), deadlineMs = PREDICATE_DEADLINE_MS }) {
  const git = makeGit(cwd, { deadline: Date.now() + deadlineMs }); // every git call has its own bound (GIT_CALL_TIMEOUT_MS) and the whole predicate a deadline (T5)
  if (!stamp || !HEX40.test(String(stamp.head)) || typeof stamp.branch !== 'string' || !HEX40.test(String(head))) return no('the stamp has no head or branch, or the head is not 40 hex');
  if (!HEX40.test(String(stamp.base_commit))) return no('the stamp has no base_commit');
  const top = git(['rev-parse', '--show-toplevel']);
  if (!top.ok) return no('not a git checkout');
  const refusal = replaceRefusal(git);
  if (refusal) return no(`git history cannot be trusted: ${refusal}`);
  if (!sameDir(top.stdout.trim(), rootOfScript)) return no(`the script runs from another checkout than the folder given (root ${rootOfScript} is not ${top.stdout.trim()})`);
  const dirty = git(['status', '--porcelain', '--untracked-files=no']);
  if (!dirty.ok) return no('git status failed');
  if (dirty.stdout.trim() !== '') return no('the folder has uncommitted changes to tracked files (dirty tree): the gate table would run uncommitted code');
  if (!git(['cat-file', '-e', `${stamp.base_commit}^{commit}`]).ok) return no('the stamp base_commit is not in this checkout');
  if (git(['branch', '--show-current']).stdout.trim() !== stamp.branch) return no(`the stamp is for branch ${stamp.branch}, not the current branch`);
  const stampAt = Date.parse(stamp.at);
  if (!(now - stampAt <= STAMP_MAX_AGE_MS)) return no('the stamp is older than 24 hours');
  if (stampAt - now > FUTURE_SLACK_MS) return no('the stamp time is in the future');
  const marker = voidMarkerOf(path.join(top.stdout.trim(), ...STAMP_REL.split('/')));
  if (marker && !(stampAt > marker.at)) return no('the stamp was voided by a pre-pr run that could not take the stamp lock (stamp.void)');
  // bodySha is the sha256 of the PR body that the caller read (counsel E4): it is required, and it must be the hash that pre-pr stamped.
  if (!/^[0-9a-f]{64}$/.test(String(bodySha ?? ''))) return no('bodySha is required: the sha256 of the PR body on GitHub');
  if (bodySha !== stamp.body_sha256) return no('the body hash changed since the stamp');
  // PASS, NOTE and SKIP rows are what a good stamp holds (a skipped CodeRabbit run is a SKIP row). Anything else, a FAIL above all, voids.
  const bad = (stamp.results ?? []).find((r) => !['PASS', 'NOTE', 'SKIP'].includes(r?.status));
  if (bad) return no(`the stamp holds a result row that is not PASS (${bad.step}: ${bad.status})`);
  // A stamp that skipped the CLI review by a flag needs a cli-skip tap at its head (pre-pr-gate). That tap is never carried (seat ruling 2): the carry would report ok and the open would still be denied.
  if (stamp.cr_skipped === true && stamp.cr_skip_reason === 'flag') return no('flag skip: the cli-skip tap is bound to the old head and is not carried (run pre-pr again)');
  const cardHead = HEX40.test(String(stamp.card_head)) ? stamp.card_head : stamp.head; // the first stamped head: a second carry must not count main's files of the first merge as card files
  if (head === stamp.head) return { ok: true, noop: true, merges: 0 };
  if (git(['merge-base', '--is-ancestor', stamp.head, head], { okStatus: [0, 1] }).status !== 0) return no('the stamp head is not an ancestor of the head (a rewound branch, or a head ahead of this one)');

  // 1. the main sha: network mode reads three sources that must agree; local mode (the pre-read) reads the local ref only and it must not have moved
  const local = localForkMain(git);
  if (!local) return no('refs/remotes/fork/main is missing in this checkout: fetch fork main first');
  let mainSha = preRead;
  if (mainSha === undefined) {
    mainSha = lsRemoteMain(git);
    if (!mainSha) return no('fork main could not be read with ls-remote');
    // The remote `fork` is git config the model can change (remote.fork.url, insteadOf): ask GitHub itself and demand the same sha (aegis 1).
    const answer = ghMain({ cwd });
    const trusted = typeof answer === 'string' && HEX40.test(answer) ? answer : null; // a Promise or any other answer is "unreadable", never a crash
    if (!trusted || trusted !== mainSha) return no(`fork main by ls-remote (${mainSha.slice(0, 8)}) is not the main that GitHub reports (${trusted ? trusted.slice(0, 8) : 'unreadable'}): the remote url may be changed, or main moved; run again`);
    if (local !== mainSha) return no(`the local fork/main ref (${local.slice(0, 8)}) is not the remote main (${mainSha.slice(0, 8)}) by ls-remote: fetch fork main first`);
  } else if (local !== mainSha) return no(`the local fork/main ref (${local.slice(0, 8)}) moved after the pre-read (${String(mainSha).slice(0, 8)}): run again`);
  if (!git(['cat-file', '-e', `${mainSha}^{commit}`]).ok) return no('fork main is not in this checkout: fetch fork main first');
  // The card files are the diff base_commit..card_head, so base_commit must be a real fork point: an ancestor of main and of the card head. A base set to the stamp head would
  // empty the card file set and let main's edit of a card file pass (counsel T3-B).
  if (git(['merge-base', '--is-ancestor', stamp.base_commit, mainSha], { okStatus: [0, 1] }).status !== 0) return no('the stamp base_commit is not an ancestor of fork main');
  if (git(['merge-base', '--is-ancestor', stamp.base_commit, cardHead], { okStatus: [0, 1] }).status !== 0) return no('the stamp base_commit is not an ancestor of the card head');

  // 2. the merges: this carry, and (T3) the chain of an earlier carry that card_head stands for
  const walk = proveChain(git, stamp.head, head, mainSha, stamp.base_commit);
  if (walk.why) return no(walk.why);
  const chains = [...walk.chain];
  if (cardHead !== stamp.head) {
    if (stamp.kept_via !== 'stamp-keep') return no('the stamp names a card_head but was not written by a carry (kept_via)');
    if (git(['merge-base', '--is-ancestor', cardHead, stamp.head], { okStatus: [0, 1] }).status !== 0) return no('the stamp card_head is not an ancestor of the stamp head');
    const earlier = proveChain(git, cardHead, stamp.head, mainSha, stamp.base_commit);
    if (earlier.why) return no(`the earlier carry cannot be proved again: ${earlier.why}`);
    chains.push(...earlier.chain);
  }

  // 3. the name sets, from git plumbing, before any import
  const mDiff = git(['diff', '--no-relative', '--name-only', '--no-renames', '-z', stamp.head, head]);
  const cDiff = git(['diff', '--no-relative', '--name-only', '--no-renames', '-z', stamp.base_commit, cardHead]);
  if (!mDiff.ok || !cDiff.ok) return no('git diff failed: the name sets cannot be read');
  // Counsel T1-B, defense in depth: main's own side of each merge (second parent against the merge base) counts as main's files too, so a merge that kept the card side of a file
  // that main also edited cannot hide main's edit from the diff of the stamp head to HEAD. The driver and attributes refusal already stops the known way to do it.
  const sideNames = [];
  for (const m of chains) {
    const mb = git(['merge-base', m.first, m.second]);
    if (!mb.ok) return no(`git merge-base failed for merge ${m.commit.slice(0, 8)}: the name sets cannot be read`);
    const side = git(['diff', '--no-relative', '--name-only', '--no-renames', '-z', mb.stdout.trim(), m.second]);
    if (!side.ok) return no('git diff failed: the second-parent names cannot be read');
    sideNames.push(...names(side.stdout));
  }
  const M = [...new Set([...names(mDiff.stdout), ...sideNames])];
  const C = names(cDiff.stdout);
  const cardSet = new Set(C.map((f) => f.toLowerCase())); // a Windows checkout ignores case
  const touched = M.filter((f) => cardSet.has(f.toLowerCase()));
  if (touched.length) return no(`main touches a card file: ${touched.slice(0, 5).join(', ')}`);

  // 4. the deny floor, read at the stamp head, before any import of repo code
  const globs = floorGlobs(git, stamp.head);
  if (!globs) return no('deny floor: review-router.config.json could not be read at the stamp head');
  for (const f of M) {
    const hit = globHit(globs, f);
    if (hit) return no(`deny floor: ${f} matches ${hit}`);
    if (CONTEXT_BUDGET_INPUT.test(f)) return no(`context-budget input changed: ${f}`);
  }

  // 5. the gate table of THIS checkout (clean tree, same root, floor passed). createRequire loads the ESM module synchronously (Node 22.12 and later).
  let pre = null;
  try { pre = require(path.join(SCRIPT_ROOT, 'scripts', 'github', 'pre-pr.mjs')); } catch { /* reported below */ }
  const gf = gatesOverride ?? pre?.gatesFor;
  if (typeof gf !== 'function') return no('the gate table could not be loaded');
  const alwaysGates = pre?.ALWAYS_GATES ?? [];
  // The scripts the always gates run (E3): a main change to one of them, or to what it imports, voids like a change to pre-pr.mjs itself.
  const alwaysScripts = alwaysGates.flatMap((g) => [g.cmd, ...(g.args ?? [])]).filter((t) => typeof t === 'string' && /^(?:\.\/)?[\w./-]+\.(?:mjs|js|ts)$/.test(t)).map((t) => t.replace(/^\.\//, ''));
  const gateClosure = importClosure(git, stamp.head, ['scripts/github/pre-pr.mjs', ...alwaysScripts]);
  const cardClosure = importClosure(git, head, C);
  // A closure that cannot be read in full fails open, so each gap voids: a cut at the limit, a specifier no file answers, a file that cannot be read, and (for the card)
  // an import whose argument is not a string. pre-pr.mjs and its libs may load code by a computed name: that is allowed there; the file with the computed import is itself in the closure.
  if (gateClosure.truncated || cardClosure.truncated) return no('import closure: too many modules to read (cut at the limit); run pre-pr again');
  const gap = [...gateClosure.unresolved, ...cardClosure.unresolved][0];
  if (gap) return no(`import closure: ${gap} cannot be resolved; run pre-pr again`);
  if (cardClosure.dynamic.length) return no(`import closure: ${cardClosure.dynamic[0]} loads code by a computed name; run pre-pr again`);
  const reached = new Set([...gateClosure.files, ...cardClosure.files].map((f) => f.toLowerCase()));
  const dep = M.find((f) => reached.has(f.toLowerCase()));
  if (dep) return no(`import closure: ${dep} is imported by pre-pr.mjs, by an always gate or by a card file`);

  // 6. the gates
  const externals = typeof pre?.buildInputExternals === 'function' ? pre.buildInputExternals(top.stdout.trim()) : [];
  const always = new Set(alwaysGates.map((g) => g.id));
  const ran = new Set((stamp.results ?? []).map((r) => /^gate:(.+)$/.exec(String(r?.step))?.[1]).filter(Boolean));
  // gatesFor drops a gate that needs a touched test path (opc-pytest has appendTouched) when main touches no such file. The carry is still safe, but only because the opc-lint surface
  // shares the glob opc/**: any main change under opc/ selects opc-ruff and opc-mypy, and a stamp that ran opc-pytest ran both. SK69 and SK69b pin this: narrow that glob and SK69 fails.
  const fromMain = gf(M, externals, null).filter((g) => !always.has(g.id) && (g.scope ?? 'tree') === 'tree' && ran.has(g.id));
  if (fromMain.length) return no(`main selects a gate the stamp ran: ${fromMain.map((g) => g.id).join(', ')}`);
  const fromCard = gf(C, externals, null).filter((g) => !always.has(g.id) && !ran.has(g.id));
  if (fromCard.length) return no(`the gate table now covers a card file with a gate the stamp did not run: ${fromCard.map((g) => g.id).join(', ')}`);
  return { ok: true, mainSha, merges: walk.chain.length };
}

// ---- the carry ----

const stampFileOf = (top) => path.join(top, ...STAMP_REL.split('/'));

/** The open PR of a branch: { number, headSha, body } or null. The real one asks GitHub (REST, never gh pr). */
function findPrReal({ branch }) {
  const r = spawnSync('gh', ['api', `repos/${GH_REPO}/pulls?state=open&head=${encodeURIComponent(`${GH_REPO.split('/')[0]}:${branch}`)}`], { encoding: 'utf8', windowsHide: true, timeout: 30_000, env: ghEnv() });
  if (r.status !== 0) return null;
  try {
    // The query is a filter, not a proof: the answer must name this branch of this repo (a branch name may hold # or &).
    const list = JSON.parse(r.stdout).filter((p) => p?.head?.ref === branch && p?.head?.repo?.full_name === GH_REPO);
    return list.length === 1 ? { number: list[0].number, headSha: String(list[0].head?.sha ?? '').toLowerCase(), body: String(list[0].body ?? '') } : null;
  } catch { return null; }
}

/** The seams of a direct call (findPr, ghMain, rootOfScript, beforeLock, crashAfter, lockWaitMs, inLockDeadlineMs) are honored only inside `node --test`. */
export const seamsOf = (deps) => (process.env.NODE_TEST_CONTEXT && deps && typeof deps === 'object' ? deps : {});

/**
 * Phase 1 of the carry, BEFORE any lock: everything heavy and everything on the network (seat ruling 12-12: no network and no long git work inside the decision store lock; counsel T5).
 * Reads the stamp, the PR on GitHub (the key is the PR number, the body hash is the hash of the body on GitHub: counsel E4), fork main (ls-remote, GitHub and the local ref must agree) and runs
 * the whole predicate. { ok: true, top, stampFile, stampText, stamp, key, bodySha, mainSha, merges } or { ok: false, why }. It writes nothing.
 */
export function carryPrepare({ cwd, fromHead, toHead, deps = {} }) {
  const D = seamsOf(deps);
  const rootOfScript = D.rootOfScript ?? scriptRoot();
  const git = makeGit(cwd, { deadline: Date.now() + PREDICATE_DEADLINE_MS });
  const top = git(['rev-parse', '--show-toplevel']);
  if (!top.ok) return no('not-a-checkout: the folder is not a git checkout');
  const stampFile = stampFileOf(top.stdout.trim());
  let stampText;
  try { stampText = readFileSync(stampFile, 'utf8'); } catch { return no('no stamp file to carry'); }
  let stamp;
  try { stamp = JSON.parse(stampText); } catch { return no('the stamp file does not parse'); }
  // The old head must be the head of the pre-pr stamp of this checkout: a tap at any other ancestor head is not the stamped one.
  if (String(stamp?.head ?? '').toLowerCase() !== fromHead) return no('not-stamp-head: the old head is not the head of the stamp of this folder');
  if (git(['rev-parse', 'HEAD']).stdout.trim().toLowerCase() !== toHead) return no('not-head: the folder HEAD is not the new head');
  const found = (D.findPr ?? findPrReal)({ cwd, branch: stamp.branch });
  if (!found || !Number.isInteger(found.number)) return no('no open PR for the branch: the carry needs the PR key');
  const key = `${GH_REPO}#${found.number}`;
  const prHead = String(found.headSha ?? '').toLowerCase();
  if (prHead !== stamp.head && prHead !== toHead) return no(`the PR head ${prHead.slice(0, 8)} is neither the stamp head nor the head`);
  const bodySha = sha256(found.body); // the body on GitHub must be the body that pre-pr checked: stampKeep compares it with stamp.body_sha256
  const verdict = stampKeep({ stamp, head: toHead, cwd, bodySha, rootOfScript, ghMain: D.ghMain ?? ghMainReal });
  if (!verdict.ok) return verdict;
  return { ok: true, top: top.stdout.trim(), stampFile, stampText, stamp, key, bodySha, mainSha: verdict.mainSha, merges: verdict.merges };
}

/** Rewrites the stamp for the new head: same time (no clock renewed), the first head kept as card_head and kept_from, the writer named. Atomic (tmp file, rename). The caller holds the stamp lock. */
export function writeCarriedStamp({ stampFile, stamp, head }) {
  const next = { ...stamp, head, card_head: stamp.card_head ?? stamp.head, kept_from: stamp.kept_from ?? stamp.head, kept_via: 'stamp-keep' };
  const tmp = `${stampFile}.${process.pid}.tmp`;
  mkdirSync(path.dirname(stampFile), { recursive: true });
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, stampFile);
}

/**
 * carryFromCwd({ cwd, deps? }) -> { ok: true, carried: [steps], noop? } | { ok: false, why }. Takes the folder only. Synchronous.
 * It reads the old head from the stamp and the new head from HEAD, then calls decisionCarry (decisions.mjs), which runs both phases: the heavy pre-lock phase (carryPrepare) and, under the
 * stamp lock and the store lock, the local re-checks and the move of the rows and the stamp.
 * deps (tests only, ignored outside node --test): findPr, ghMain, rootOfScript, beforeLock, crashAfter, failStampWrite, lockWaitMs, inLockDeadlineMs.
 */
export function carryFromCwd({ cwd, deps = {} }) {
  const D = seamsOf(deps);
  const prevSeams = testSeams;
  if (D.rootOfScript) setTestSeams({ ...testSeams, rootOfScript: D.rootOfScript });
  try {
    const git = makeGit(cwd);
    const top = git(['rev-parse', '--show-toplevel']);
    if (!top.ok) return no('not a git checkout');
    let stamp;
    try { stamp = JSON.parse(readFileSync(stampFileOf(top.stdout.trim()), 'utf8')); } catch { return no('no stamp file to carry'); }
    const head = git(['rev-parse', 'HEAD']).stdout.trim().toLowerCase();
    if (!HEX40.test(String(stamp?.head)) || !HEX40.test(head)) return no('the stamp has no head, or HEAD cannot be read');
    if (head === String(stamp.head).toLowerCase()) return { ok: true, noop: true, carried: [] };
    const dec = require('./decisions.mjs');
    const moved = dec.decisionCarry({ cwd, fromHead: String(stamp.head).toLowerCase(), toHead: head, deps });
    return moved.ok ? { ok: true, carried: moved.carried } : no(moved.reason);
  } finally {
    testSeams = prevSeams;
  }
}
