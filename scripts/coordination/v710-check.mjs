#!/usr/bin/env node
// V7.10 check: does a head that is the GO head plus one or more merges of fork/main keep the seat's GO? (card coord-v710-merge-check)
//   node scripts/coordination/v710-check.mjs --go <GO head> --new <new head> --files a,b
// Exit 0 = the GO stays. 1 = the seat must read the head. 2 = a usage or git error.
//
// The new head is the GO head plus one or more merges (at most 10): each commit on the first-parent chain back to the GO head is a merge of two parents, and its second parent is an ancestor of
// refs/remotes/fork/main (no fetch here: run `git fetch fork` first). A style commit between the GO head and the merge fails this
// on purpose: the seat reads it.
// Check 1 (own lines): the branch's own +/- lines on the card files, before the merge (merge-base of the GO head and the second
//   parent, to the GO head) and after it (the second parent, to the new head). Equal lines keep the GO. Main touching a card file
//   in another place changes neither list. The old command, `git diff <GO> <new> -- <files>`, fails there by its letter.
// Check 2 (names): `git diff --name-only fork/main...<new>` lists only card files and their dist files. A hook source card file
//   .claude/hooks/src/<name>.ts has the dist files .claude/hooks/dist/<name>.mjs and .claude/hooks/dist/.build-inputs.json.
// --files is required (exit 2 without it): the card files are the scope of check 1, so a card file the merge undid still shows. A default taken from
// the post-merge name list would drop it. Check 1 compares card paths only; check 2 alone adds their dist files.
// Check 1 also compares the file-mode changes (git diff --raw): a lost executable bit is in the diff header, not in a hunk.
// A binary card file gives no text lines: any binary notice in the card paths fails check 1, so the seat reads it.
// Known limit of check 1: it compares lines, not positions. The same +/- pair moved between two places in a file looks equal. Check 3 sees it.
// Check 3 (merge tree): each merge of the chain, against its own two parents, has the tree that `git merge-tree --write-tree` makes of them. Any other tree
//   is an edit made inside the merge: exit 1, with the merge and the files. A real conflict is exit 1 too and says "conflict": a person fixed it, so it needs a new GO.
//   One exception (seat ruling 2026-12-22): a new content of a dist file that check 2 permits for this card is a rebuild. It keeps the GO and the line names it.
//   A new mode, a new type, an added or a deleted dist file is no rebuild. Nor is a dist file with a conflict that one side does not have, that is still as git left it, or that holds a marker line.
//   So a good rebuild after a hook rename fails too when git moves the conflict to the new name: main never had that file. It costs one seat read.
//   Check 1 still compares a dist file that --files lists, so a rebuild with new lines is exit 1 there.
//   Git settings of a clone can change the merge and git's own merge in the same way, and then nothing differs. So the merge shape and check 3 read a temporary bare
//   repository that borrows only the objects of the clone (isolatedGitRunner): no config, attributes, replace ref, graft or shallow list reaches them. Checks 1 and 2 read the
//   clone, with no GIT_* variable of the caller and no global config (safeGitEnv): GIT_REPLACE_REF_BASE or GIT_GRAFT_FILE could hide a file from them.
//   The check ends with exit 2 and the cause when the clone has a replace ref, a grafts file, an info/attributes file, a merge driver or core.attributesFile
//   (replaceRefusal of the stamp carry). Known limits: an object file that was changed on disk, fork/main as this clone names it when the caller gives no forkMain, a
//   short --go or --new that is also a branch name, and a session that changes the git program or this temporary repository. A merge rule in a committed .gitattributes is not read: a merge that used one fails and asks for a new GO.
//   The clone still reaches checks 1 and 2 in three ways: diff.ignoreSubmodules in its config hides a submodule change outside the card from check 2 (this repository has no submodule),
//   a textconv program in its config hides a line from check 1 (check 3 still sees an edit made inside a merge), and a forged commit-graph file moves their merge base.
//   A .gitattributes with a conflict-marker-size under 7 makes marker lines that check 3 does not know. Check 3 does not look if the source of a rebuilt dist file still exists.
// When check 1 fails it also prints one cap line: STOP cap when the next pre-pr will skip the CLI at the cap and the Open will be denied (see capLines), or
//   "cap state not checked: <why>" when the counter or the branch cannot be read. The exit code is not changed by it.
// Read-only: it changes no file, no index and no ref of the clone. git merge-tree writes its objects into the temporary repository, which goes away at the end.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeGit as makeCarryGit, replaceRefusal, safeGitEnv } from '../github/lib/stamp-keep-git.mjs';
import { CR_RUN_LIMIT, countedRuns, crPaths, finishedRuns, partialEarnedFor } from '../github/pre-pr.mjs';
import { gitRunner, isolatedGitRunner } from '../github/review-status.mjs';

const FORK_MAIN = 'refs/remotes/fork/main';
const DIST_DIR = '.claude/hooks/dist/';
const TREE_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const SHOW_MAX = 60;
/** The limit of one git call of the refusal and of check 3. The 5 s of the stamp carry protect a lock. This check holds no lock, and a busy machine is slow. */
const SAFE_GIT_LIMIT_MS = 60_000;

class GitError extends Error {}

const unique = (xs) => [...new Set(xs)];
const linesOf = (text) => text.split(/\r?\n/).filter(Boolean);

/** The dist files of a hook source card file: dist/<name>.mjs and dist/.build-inputs.json. Other files have none. */
export function distOf(file) {
  const m = /^\.claude\/hooks\/src\/(?:.*\/)?([^/]+)\.ts$/.exec(file);
  return m ? [`.claude/hooks/dist/${m[1]}.mjs`, '.claude/hooks/dist/.build-inputs.json'] : [];
}

/** The file-mode changes of a `git diff --raw` text, one entry per file whose old and new mode differ. */
export function modeChanges(raw) {
  return linesOf(raw).filter((l) => l.startsWith(':')).map((l) => {
    const [meta, file] = l.split('\t');
    const [oldMode, newMode] = meta.slice(1).split(' ');
    return oldMode === newMode ? null : `${file}\tmode ${oldMode}>${newMode}`;
  }).filter(Boolean);
}

/** The own +/- lines of a `git diff -U0` text, each tagged with its file. Lines before the first @@ of a file (headers) are skipped. */
export function ownLines(diff) {
  const out = [];
  let file = '';
  let inHunk = false;
  for (const line of diff.split(/\r?\n/)) {
    const head = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (head) { file = head[2]; inHunk = false; continue; }
    if (line.startsWith('@@')) { inHunk = true; continue; }
    if (inHunk && (line.startsWith('+') || line.startsWith('-'))) out.push(`${file}\t${line}`);
  }
  return out;
}

/** The git of checks 1 and 2. A GIT_* variable of the caller can show it another commit or other parents, so none reaches it. */
function makeGit(cwd) {
  return (args, { okStatus = [0] } = {}) => {
    const r = spawnSync('git', args, { cwd, env: safeGitEnv(), encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
    if (r.error || !okStatus.includes(r.status)) throw new GitError(`git ${args[0]} failed: ${String(r.stderr || r.error?.message || '').split('\n')[0]}`);
    return { status: r.status, stdout: r.stdout };
  };
}

/** Throws when the clone has a setting that can hide an edit from checks 1 and 2. The cause comes first: ship-ask.mjs cuts the text at 80 characters. */
function refuseHiddenEdits(cwd) {
  const refusal = replaceRefusal(makeCarryGit(cwd, { timeoutMs: SAFE_GIT_LIMIT_MS }));
  if (refusal) throw new GitError(`${refusal}. No merge was judged: git's answers cannot be trusted here`);
}

/**
 * The git of the merge shape and of check 3: { git, close }. It knows the objects of the clone and no ref, so every commit is a full sha.
 * The commit-graph file comes with the objects and git takes the parents of a commit from it, so it is off.
 */
export function isolatedGit(cwd) {
  const run = isolatedGitRunner(gitRunner(cwd));
  const git = (args, { okStatus = [0] } = {}) => {
    const r = run(['-c', 'core.commitGraph=false', ...args], { timeout: SAFE_GIT_LIMIT_MS });
    if (!okStatus.includes(r.status)) throw new GitError(`git ${args[0]} failed: ${r.stderr.split('\n')[0]}`);
    return r;
  };
  return { git, close: run.close };
}

/**
 * The commit that `rev` names. The clone gives only the sha of the name. The isolated git reads the object behind it: a replace ref of the clone can turn
 * a commit into a tag of another commit, and a `^{commit}` in the clone would follow that tag.
 */
const commitOf = (git, isolatedRun, rev) => {
  const sha = git(['rev-parse', '--verify', '--quiet', rev]).stdout.trim();
  return isolatedRun(['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]).stdout.trim();
};

/** The merge limit of one chain: more merges than this need a seat read. */
const MAX_MERGES = 10;

/**
 * The refusals of the merge shape. The first-parent chain from the new head back to the GO head must be merges of two parents only, and the
 * second parent of each must be an ancestor of fork/main. Empty problems when the shape holds. `second` is the second parent of the newest merge.
 */
function shapeProblems(git, go, head, base = FORK_MAIN) {
  const chain = [];
  const problems = [];
  let cur = head;
  while (cur !== go) {
    const parents = git(['rev-list', '--parents', '-n', '1', cur]).stdout.trim().split(/\s+/).slice(1);
    if (parents.length !== 2) {
      if (cur === head) return { problems: [`FAIL shape: ${head.slice(0, 8)} is not a merge of two parents (${parents.length} parent(s))`] };
      return { problems: [`FAIL shape: ${cur.slice(0, 8)} sits between the GO head ${go.slice(0, 8)} and the new head and is not a merge of two parents: a commit between them needs a seat read`] };
    }
    chain.push({ commit: cur, first: parents[0], second: parents[1] });
    if (chain.length > MAX_MERGES) return { problems: [`FAIL shape: more than ${MAX_MERGES} merges between the GO head ${go.slice(0, 8)} and the new head: the seat must read it`] };
    cur = parents[0];
  }
  for (const { commit, second } of chain) {
    const onMain = git(['merge-base', '--is-ancestor', second, base], { okStatus: [0, 1] }).status === 0;
    if (!onMain) problems.push(`FAIL shape: the second parent ${second.slice(0, 8)} of merge ${commit.slice(0, 8)} is not an ancestor of fork/main`);
  }
  return { problems, second: chain[0].second, merges: chain.length, chain };
}

/** The paths that check 2 permits for this card: the card files and the dist files of its hook sources. */
const permittedPaths = (files) => new Set([...files, ...files.flatMap(distOf)]);

/** Check 2: the names the merge brings against fork/main are card files or their dist files. */
function namesCheck(git, head, files, base = FORK_MAIN) {
  // --no-renames: with rename detection on, a control-plane file renamed into a card file lists only the new name and check 2 passes.
  const names = git(['diff', '--name-only', '--no-renames', '-z', `${base}...${head}`]).stdout.split('\0').filter(Boolean);
  const allowed = permittedPaths(files);
  const extra = names.filter((n) => !allowed.has(n));
  const line = extra.length ? `FAIL check 2 (names): not card files: ${extra.join(', ')}` : `PASS check 2 (names): ${names.length} file(s), all card files or their dist files`;
  return { ok: extra.length === 0, line };
}

/** Check 1: the branch's own lines and file-mode changes on the card files (the card paths only, no dist files), before and after the merge. */
function ownLinesCheck(git, go, head, second, paths, merges = 1) {
  const base = git(['merge-base', go, second]).stdout.trim();
  const text = (a, b) => git(['diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', a, b, '--', ...paths]).stdout;
  const [textBefore, textAfter] = [text(base, go), text(second, head)];
  const binary = [textBefore, textAfter].flatMap((t) => linesOf(t).filter((l) => /^Binary files .* differ$|^GIT binary patch/.test(l)));
  if (binary.length) return { ok: false, lines: ['FAIL check 1 (own lines): a card file is binary, so its lines cannot be compared: the seat must read it', ...unique(binary).slice(0, 5).map((l) => `    ${l}`)] };
  const raw = (a, b) => modeChanges(git(['diff', '--raw', '--no-abbrev', '--no-renames', a, b, '--', ...paths]).stdout);
  const before = [...ownLines(textBefore), ...raw(base, go)];
  const after = [...ownLines(textAfter), ...raw(second, head)];
  if (before.length === after.length && before.every((l, i) => l === after[i])) return { ok: true, lines: [`PASS check 1 (own lines): ${before.length} line(s) equal before and after ${merges > 1 ? `${merges} merges` : 'the merge'}`] };
  const show = (tag, xs) => [`  ${tag} (${xs.length}):`, ...xs.slice(0, SHOW_MAX).map((l) => `    ${l}`), ...(xs.length > SHOW_MAX ? [`    ... ${xs.length - SHOW_MAX} more`] : [])];
  return { ok: false, lines: [`FAIL check 1 (own lines): ${merges > 1 ? 'the merges changed' : 'the merge changed'} the branch's own lines`, ...show('before the merge', before), ...show('after the merge', after)] };
}

/**
 * The merge that git itself makes of two commits: { tree, conflict, names }, names = the files with a conflict. The exit code alone does not tell a conflict
 * from an error: git merge-tree exits 1 for both, and only a conflict prints a tree id first. No tree id is a git error, so it throws.
 * `git` is the one of isolatedGit.
 */
export function gitsOwnMerge(git, first, second) {
  const r = git(['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', first, second], { okStatus: [0, 1] });
  const [tree, ...names] = r.stdout.split('\0');
  if (!TREE_ID.test(tree)) throw new GitError(`git merge-tree gave no tree for ${first.slice(0, 8)} and ${second.slice(0, 8)}`);
  return { tree, conflict: r.status === 1, names: unique(names.filter(Boolean)) };
}

/** What differs between two trees: [{ path, what }], what = 'content' for a new content of the same plain file, else a word for it. Submodules are listed too. */
function treeChanges(git, from, to) {
  const parts = git(['diff-tree', '-r', '-z', '--raw', '--no-abbrev', '--no-renames', from, to]).stdout.split('\0');
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [oldMode, newMode, , , status] = parts[i].slice(1).split(' ');
    const plain = oldMode === newMode && /^100/.test(newMode);
    const word = { A: 'added', D: 'deleted' }[status] ?? (oldMode === newMode ? 'not a plain file' : `mode ${oldMode}>${newMode}`);
    out.push({ path: parts[i + 1], what: status === 'M' && plain ? 'content' : word });
  }
  return out;
}

/** The text of a merge that check 3 fails: the files with a conflict first, then the files that changed with none. */
function mergeProblem({ conflict, names }, changes) {
  const show = (paths) => paths.map((p) => {
    const what = changes.find((c) => c.path === p)?.what ?? 'content';
    return what === 'content' ? p : `${p} (${what})`;
  }).join(', ');
  const rest = show(changes.map((c) => c.path).filter((p) => !names.includes(p)));
  if (!conflict) return `is not the merge that git makes of its two parents: ${rest || 'git names no path'}`;
  return `had a real conflict that was fixed by hand, so it needs a new GO: ${show(names) || 'git names no path'}${rest ? `; changed with no conflict: ${rest}` : ''}`;
}

/** A line that git writes into a file with a conflict: the start, the base, the separator or the end marker. */
export const CONFLICT_LINE = /^(?:(?:<{7,}|\|{7,}|>{7,})(?: |\r?$)|={7,}\r?$)/m;

/**
 * The files of `names` (the files with a conflict) that no rebuild fixed: one side of the merge does not have the file, so no build makes it for both,
 * or the content is still the one of git's own merge, or a marker line is left. A side that git cannot read counts as a side without the file.
 */
function openConflicts(git, { commit, first, second }, names, changes) {
  const has = (side, name) => git(['cat-file', '-e', `${side}:${name}`], { okStatus: [0, 1, 128] }).status === 0;
  return names.filter((n) => !has(first, n) || !has(second, n) || !changes.some((c) => c.path === n)
    || CONFLICT_LINE.test(git(['cat-file', 'blob', `${commit}:${n}`]).stdout));
}

/** Check 3: each merge of the chain is the merge that git makes of its two parents. Only a rebuilt dist file of this card may differ, and the line names it. */
function mergeTreeCheck(git, chain, files) {
  const allowed = permittedPaths(files);
  const mayRebuild = (p) => p.startsWith(DIST_DIR) && allowed.has(p);
  const lines = [];
  const rebuilt = new Set();
  let conflicts = false;
  for (const { commit, first, second } of chain) {
    const own = gitsOwnMerge(git, first, second);
    const tree = git(['rev-parse', '--verify', '--quiet', `${commit}^{tree}`]).stdout.trim();
    if (own.tree === tree && !own.conflict) continue;
    const changes = own.tree === tree ? [] : treeChanges(git, own.tree, tree);
    const names = unique([...own.names, ...changes.map((c) => c.path)]);
    const rebuild = names.length > 0 && names.every(mayRebuild) && changes.every((c) => c.what === 'content');
    const open = rebuild ? openConflicts(git, { commit, first, second }, own.names, changes) : [];
    if (rebuild && !open.length) {
      for (const n of names) rebuilt.add(n);
      conflicts ||= own.conflict;
      continue;
    }
    const problem = open.length ? `has a dist conflict that is no rebuild (the conflict is still in the file, or one side has no such file): ${open.join(', ')}` : mergeProblem(own, changes);
    lines.push(`FAIL check 3 (merge tree): merge ${commit.slice(0, 8)} ${problem}`);
  }
  if (lines.length) return { ok: false, lines };
  if (rebuilt.size) return { ok: true, lines: [`PASS check 3 with dist changes: ${[...rebuilt].join(', ')} (conflict: ${conflicts ? 'yes' : 'no'}); hooks-build in pre-pr and CI prove them`] };
  return { ok: true, lines: [`PASS check 3 (merge tree): ${chain.length} merge(s) equal the merge that git makes`] };
}

/**
 * Part B (card prepr-test-list-one-per-line): when check 1 fails, will the next pre-pr skip the CodeRabbit CLI at the cap, so that the pre-pr gate
 * denies the Open? That is so when the branch used all its counted CLI runs, no run finished with a PASS and no partial run earned the cap: the same
 * three facts the gate reads (countedRuns, finishedRuns, partialEarnedFor of pre-pr.mjs). A missing counter file is zero runs. A read that fails says
 * "cap state not checked: <why>": a failed read never goes quiet. Returns the lines to print (none when the cap holds no problem).
 */
export function capLines(cwd, head) {
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', windowsHide: true });
  const cur = spawnSync('git', ['branch', '--show-current'], { cwd, encoding: 'utf8', windowsHide: true });
  const root = top.status === 0 ? top.stdout.trim() : '';
  const branch = cur.status === 0 ? cur.stdout.trim() : '';
  if (!root) return ['cap state not checked: this folder is not a git checkout'];
  if (!branch) return ['cap state not checked: detached head, no branch name for the run counter'];
  // The counter is the counter of the branch of this checkout. The head must be on that branch, else the seat (check-go runs in its own checkout) would read another branch's counter.
  const onBranch = spawnSync('git', ['merge-base', '--is-ancestor', head, 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (onBranch.status === 1) return [`cap state not checked: ${head.slice(0, 8)} is not on ${branch}, the branch of this checkout`];
  if (onBranch.status !== 0) return [`cap state not checked: git could not place ${head.slice(0, 8)} on ${branch}`];
  let used;
  try {
    const file = crPaths(root, branch).counter;
    let rows = [];
    if (existsSync(file)) {
      const doc = JSON.parse(readFileSync(file, 'utf8'));
      if (!doc || !Array.isArray(doc.runs)) throw new Error('no runs list');
      rows = doc.runs;
    }
    used = countedRuns(rows);
    if (used < CR_RUN_LIMIT || finishedRuns(root, branch) > 0 || partialEarnedFor(root, rows, head).earned > 0) return [];
  } catch (err) {
    return [`cap state not checked: the run counter of ${branch} is unreadable (${String(err.message).split('\n')[0].slice(0, 80)})`];
  }
  return [`STOP cap: ${used} CLI runs are used on ${branch} and none finished with a PASS or earned the cap: the next pre-pr skips the CLI at the cap and the Open is denied. The seat orders the work so the last CLI run reviews the head that opens.`];
}

/** { exitCode, lines }: 0 keeps the GO, 1 needs a seat read, 2 is a usage or git error. */
export function v710Check({ cwd, go, head, files, forkMain }) {
  if (!Array.isArray(files) || files.length === 0) return { exitCode: 2, lines: ['v710-check: --files is required: pass the card files (a,b)'] };
  // forkMain (optional, 40 hex): the main a caller already proved. The merge is judged against that sha, not against the ref, which a session can move.
  // A pin that is not a full lowercase sha is a caller bug: exit 2, never a silent fall back to the ref (that would drop the pin). Empty or absent means no pin.
  if (forkMain !== undefined && forkMain !== '' && !/^[0-9a-f]{40}$/.test(forkMain)) return { exitCode: 2, lines: ['v710-check: forkMain must be a full 40-character lowercase sha'] };
  let isolated;
  try {
    // Git reads the card paths from the folder it runs in: from a subfolder check 1 would compare nothing and pass. So every check runs in the top folder.
    const top = makeGit(cwd)(['rev-parse', '--show-toplevel']).stdout.trim();
    const git = makeGit(top);
    if (git(['rev-parse', '--show-prefix']).stdout.trim()) throw new GitError(`core.worktree names a subfolder, so check 1 would compare nothing: ${top}`);
    refuseHiddenEdits(top);
    isolated = isolatedGit(top);
    const goSha = commitOf(git, isolated.git, go);
    const headSha = commitOf(git, isolated.git, head);
    const base = commitOf(git, isolated.git, forkMain ? forkMain : FORK_MAIN);
    // The new head is the GO head: no merge came in, so nothing changed since the GO. The merge walk below needs at least one merge.
    if (goSha === headSha) return { exitCode: 0, lines: [`same head: ${headSha.slice(0, 8)} is the GO head, no merge to check`, 'V7.10: the GO stays'] };
    const shape = shapeProblems(isolated.git, goSha, headSha, base);
    if (shape.problems.length) return { exitCode: 1, lines: [...shape.problems, 'V7.10: the seat must read this head'] };
    const names = namesCheck(git, headSha, files, base);
    const own = ownLinesCheck(git, goSha, headSha, shape.second, files, shape.merges);
    const tree = mergeTreeCheck(isolated.git, shape.chain, files);
    const ok = names.ok && own.ok && tree.ok;
    const cap = own.ok ? [] : capLines(cwd, headSha);
    return { exitCode: ok ? 0 : 1, lines: [own.lines, names.line, tree.lines, cap, ok ? 'V7.10: the GO stays' : 'V7.10: the seat must read this head'].flat() };
  } catch (err) {
    return { exitCode: 2, lines: [`v710-check: ${err.message}`] };
  } finally { isolated?.close(); }
}

function parseArgs(argv) {
  const opts = { go: null, head: null, files: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--go') opts.go = argv[(i += 1)] ?? null;
    else if (argv[i] === '--new') opts.head = argv[(i += 1)] ?? null;
    else if (argv[i] === '--files') opts.files = unique(String(argv[(i += 1)] ?? '').split(',').map((s) => s.trim()).filter(Boolean));
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (!opts.go || !opts.head || !opts.files?.length) throw new Error('usage: v710-check.mjs --go <GO head> --new <new head> --files a,b (the card files; --files is required)');
  return opts;
}

function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (err) { console.error(`v710-check: ${err.message}`); process.exit(2); }
  const r = v710Check({ cwd: process.cwd(), ...opts });
  for (const l of r.lines) console.log(l);
  process.exit(r.exitCode);
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)); }
}
if (isDirectRun()) main();
