#!/usr/bin/env node
/**
 * head-report.mjs: one command for a builder's new head (card coord-seat-head-report, plan .claudedocs/coordination/seat-scale/plan-v2.md section 4 step 1).
 *
 * Why: builders report a head in prose (rule S7a), and at one GO the seat missed a check that CLI run 1 then found. The parts exist but run one at a
 * time: git fetch and the behind count, the diff against fork/main, the files outside the GO row, the summary check, the listed-id scan, seat-facts
 * check-go and the pre-pr preflight. This command runs them once and prints ONE block of forty lines or fewer, flagged lines first.
 *
 * Usage (run in the checkout that holds the head):
 *   node scripts/coordination/head-report.mjs --lane LANE [--body <pr-body.md>] [--critic <text>] [--ask <text>] [--list-root <dir>]
 *   --body       the PR body draft for the preflight. Without it the preflight does not run: a NOT RUN line says so (the exit code is not changed).
 *   --critic     the builder's CRITIC verdict, printed as given. --ask the one answer the builder needs. Both are scanned for listed ids: a hit makes that
 *                line a FAIL with rule names and a count, and the text is not printed.
 *   --list-root  the list folder for scan-listed.mjs (--root there). Default: the scan tool's own default.
 *
 * The block (S7a labels): flagged lines first (STOP, FLAG, NOTE), then HEAD, STAT, GO, STEPS, FILES, STOPPED BECAUSE, CRITIC, NOT RUN, ASK.
 *   STOP: git fetch fork failed, or the head is behind fork/main (V7.11: a failed fetch is a stop). One fetch per run; every check uses its result.
 *   OUTSIDE: a changed file outside the newest go row's file list of the lane. A lane that starts with re- takes the list from program.mjs check --diff
 *   (the backticked Owns of the map). A lane with no go row lists every file and says "no file list yet". Free text of a lane scope is never read.
 * Rows: a head that check-go keeps writes a go-kept row (check-go does that). Any other head writes one head-report row. This command never writes a go row.
 * It runs the preflight only (pre-pr.mjs --preflight), never a full pre-pr, and never takes the run lock.
 * It never prints a matched listed-id token: the scan tool prints rule names and counts, and this command copies only those.
 * Exit: 0 a clean block or GO KEPT, 1 a STOP or a flagged line, 2 a usage or git error.
 *
 * Test seams, read ONLY when HEAD_REPORT_ALLOW_ENV is exactly "1": HEAD_REPORT_PREPR_CLI (stands in for pre-pr.mjs), HEAD_REPORT_PROGRAM_CLI (program.mjs).
 * Imports: seat-facts.mjs (checkGo, readRows, writeRow) and the summary library. Child processes: git, scan-listed.mjs, program.mjs, pre-pr.mjs.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkGo, readRows, writeRow } from './seat-facts.mjs';
import { SUMMARY_REL, checkSummary } from '../github/lib/pr-summary.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const MAX_LINES = 40;
const MAX_OUTSIDE = 8;
const MAX_TEXT = 300;
const FORK_MAIN = 'refs/remotes/fork/main';
const RULE_NAME = /^[a-z][a-z0-9-]{0,30}$/;

class UsageError extends Error {}

const seamsOn = (env) => env.HEAD_REPORT_ALLOW_ENV === '1';
const printable = (s) => String(s).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, MAX_TEXT);

// ---------- children ----------

function gitIn(cwd) {
  return (args, ok = [0]) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024, timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    if (r.error || !ok.includes(r.status)) throw new Error(`git ${args[0]} failed: ${String(r.stderr || r.error?.message || '').split('\n')[0]}`);
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
}

/** The summary library wants a git function that never throws: { status, stdout }. */
function softGit(cwd) {
  return (args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024 }); return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; };
}

/** One scan of a text with scan-listed.mjs (stdin). { ran, hit, rules, hits }: rule names and a count only, never a token. */
function scanText(text, listRoot) {
  const args = [path.join(HERE, 'scan-listed.mjs'), '--json', ...(listRoot ? ['--root', listRoot] : []), '-'];
  const r = spawnSync(process.execPath, args, { input: text, encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024, timeout: 120_000 });
  if (r.status !== 0 && r.status !== 1) return { ran: false, hit: false, rules: [], hits: 0 };
  let hits = [];
  try { hits = JSON.parse(r.stdout)?.files?.[0]?.hits ?? []; } catch { return { ran: false, hit: false, rules: [], hits: 0 }; }
  const rules = [...new Set(hits.map((h) => h.rule).filter((n) => typeof n === 'string' && RULE_NAME.test(n)))];
  return { ran: true, hit: r.status === 1 || hits.length > 0, rules, hits: hits.length };
}

/**
 * The text a diff adds, without the diff's own header lines. A blob hash on an index line can hold a run of digits that the bare-number rule
 * of the scan reads as an id; a removed line is gone from the head. So the scan reads the added lines only. Inside a hunk every line that starts
 * with a plus sign is content, also one that starts with two plus signs (`++counter;` is `+++counter;` in the diff); the header lines come before the first hunk.
 */
export function addedLines(diff) {
  const out = [];
  let inHunk = false;
  for (const line of String(diff).split('\n')) {
    if (line.startsWith('diff --git ')) inHunk = false;
    else if (line.startsWith('@@')) inHunk = true;
    else if (inHunk && line.startsWith('+')) out.push(line.slice(1));
  }
  return out.join('\n');
}

/**
 * The text with the head sha of this run replaced by a marker, so the scan does not read the digits of our own commit hash as a listed number.
 * Only whole tokens of seven to forty hex characters that are the start of the head count: the full sha or a prefix of it. All other digits stay.
 */
export function maskHead(text, head) {
  const full = String(head).toLowerCase();
  return String(text).replace(/(?<![0-9a-zA-Z])[0-9a-fA-F]{7,40}(?![0-9a-zA-Z])/g, (token) => (full.startsWith(token.toLowerCase()) ? '<head>' : token));
}

const scanWords = (s) => `rules ${s.rules.join(', ') || 'unknown'}, ${s.hits} hit(s)`;

// ---------- the checks ----------

function fetchAndBehind(git, head) {
  const f = spawnSync('git', ['fetch', 'fork'], { cwd: git.top, encoding: 'utf8', windowsHide: true, timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  const fetchFailed = f.error || f.status !== 0;
  const detail = String(f.stderr || f.error?.message || '').split('\n').find((l) => l.trim()) ?? 'no detail';
  const ref = git(['rev-parse', '--verify', '--quiet', FORK_MAIN], [0, 1]).stdout.trim();
  // A failed fetch is the primary result, also when no base ref exists: the STOP block must still print (the checks that need the base do not run).
  if (!ref && !fetchFailed) throw new Error(`${FORK_MAIN} does not exist: add the fork remote and fetch it`);
  const behind = fetchFailed || !ref ? null : Number(git(['rev-list', '--count', `${head}..${FORK_MAIN}`]).stdout.trim());
  return { fetchFailed, detail: printable(detail), behind, baseMissing: !ref };
}

function diffFiles(git, head) {
  // -z: each record is NUL-ended and the path is literal (no quoting of non-ASCII characters). The path starts after the second tab.
  const rows = git(['diff', '--numstat', '-z', '--no-renames', `${FORK_MAIN}...${head}`]).stdout.split('\0').filter(Boolean);
  return rows.map((rec) => {
    const [a, d, ...p] = rec.split('\t');
    return { add: Number(a) || 0, del: Number(d) || 0, file: p.join('\t') };
  });
}

function newestGoRow(lane, env) {
  const rows = readRows({ kind: 'go', lane }, { env }).sort((a, b) => b.name.localeCompare(a.name));
  return rows[0] ?? null;
}

/** { source, outside[], note } for a lane that is not a review-engine lane: the newest go row of the lane, or no list at all. */
function outsideFromGoRow(lane, files, env) {
  const row = newestGoRow(lane, env);
  if (!row) return { source: 'none', outside: [], goHead: null };
  const allowed = new Set([...row.row.files, ...(row.row.facts.nextFiles ?? [])]);
  return { source: 'go-row', outside: files.map((f) => f.file).filter((f) => !allowed.has(f)), goHead: row.row.head };
}

/** program.mjs check --diff for a review-engine lane: the OUTSIDE lines of its output. */
function outsideFromProgram(lane, head, top, env) {
  const cli = (seamsOn(env) && env.HEAD_REPORT_PROGRAM_CLI) || path.join(REPO, 'scripts', 'review-engine', 'program.mjs');
  const r = spawnSync(process.execPath, [cli, 'check', '--diff', lane, '--branch', head, '--base', FORK_MAIN], { cwd: top, encoding: 'utf8', windowsHide: true, timeout: 120_000, env });
  const stdout = String(r.stdout ?? '');
  const outside = stdout.split('\n').map((l) => /^OUTSIDE (.+)$/.exec(l.trim())?.[1]).filter(Boolean);
  return { source: 'program', outside, goHead: null, error: programError(r, stdout) };
}

/** The reason that the outside list of program.mjs cannot be trusted, or null. Exit 1 with no RESULT line is an error of the program, not a clean list. */
function programError(r, stdout) {
  if (/linked worktree/.test(String(r.stderr ?? ''))) return 'program.mjs refuses a linked worktree: run head-report from the primary checkout for a re- lane';
  if (r.status !== 0 && r.status !== 1) return `program.mjs check --diff exited ${r.status}`;
  if (!/^RESULT /m.test(stdout)) return `program.mjs check --diff gave no result (exit ${r.status}): the outside list is unknown`;
  return null;
}

function goLines(lane, head, top, env) {
  try {
    const r = checkGo({ lane, head, cwd: top, env });
    return { kept: r.exitCode === 0, lines: r.lines.map(printable), error: null };
  } catch (err) {
    return { kept: false, lines: [], error: printable(err.message) };
  }
}

/** The file and line counts of the summary detail, "(4 files, +12 -1)", are not ids: a count can equal a listed number, so the scan of the detail does not read them. */
const maskCounts = (text) => String(text).replace(/\(\d+ files?, \+\d+ -\d+\)/g, '(counts)');

/** The summary check, with the scan of the summary text and of its detail line. The head sha of the run is masked before each scan (maskHead). */
function summaryStep(top, head, branch, scanOf) {
  const s = checkSummary({ root: top, head, branch, base: 'fork/main', git: softGit(top) });
  let text = null;
  try { text = readFileSync(path.join(top, SUMMARY_REL), 'utf8'); } catch { /* the summary check already says it is missing */ }
  const detailScan = scanOf(maskHead(maskCounts(printable(s.result.detail)), head));
  const detail = detailScan.ran && !detailScan.hit ? printable(s.result.detail) : '[detail withheld: a listed id, or the scan did not run]';
  return { status: s.result.status, detail, scan: text === null ? null : scanOf(maskHead(text, head)) };
}

function preflightStep(body, top, env) {
  if (!body) return { ran: false };
  const cli = (seamsOn(env) && env.HEAD_REPORT_PREPR_CLI) || path.join(REPO, 'scripts', 'github', 'pre-pr.mjs');
  const r = spawnSync(process.execPath, [cli, '--preflight', '--body', body, '--json'], { cwd: top, encoding: 'utf8', windowsHide: true, timeout: 300_000, env });
  let json = null;
  try { json = JSON.parse(r.stdout.split('\n').filter(Boolean).pop() ?? ''); } catch { /* an unreadable answer is a failure below */ }
  const failing = (json?.results ?? []).filter((x) => x.status === 'FAIL');
  const ok = r.status === 0 && json?.ok === true;
  return { ran: true, ok, failing: failing.map((x) => ({ step: String(x.step), detail: String(x.detail ?? '') })), unreadable: json === null };
}

function builderLine(label, text, scanOf) {
  if (text === null) return null;
  const s = scanOf(text);
  if (!s.ran) return { fail: true, line: `${label} FAIL scan did not run: text not printed` };
  if (s.hit) return { fail: true, line: `${label} FAIL ${scanWords(s)}: text not printed` };
  return { fail: false, line: `${label} ${printable(text)}` };
}

// ---------- file names ----------

const NAME_WITHHELD = '[name withheld: a listed id, or the scan did not run]';

/**
 * A file name can hold a listed id although no added line does. Every name that is printed or stored goes through the same scan as the text.
 * One scan of all names; only when it hits (or does not run) is each name scanned alone. The literal path stays for the scope comparison.
 */
function guardNames(names, scanOf) {
  const all = [...new Set(names)];
  if (!all.length) return { show: (n) => printable(n), withheld: 0 };
  // The scan reads the printed form (cut at MAX_TEXT, control characters gone): a cut can make an id that the raw name does not hold.
  const batch = scanOf(all.map(printable).join('\n'));
  let bad = new Set();
  if (!batch.ran) bad = new Set(all);
  else if (batch.hit) {
    bad = new Set(all.filter((n) => { const s = scanOf(printable(n)); return !s.ran || s.hit; }));
    if (!bad.size) bad = new Set(all); // a hit that no single name explains: withhold all (fail closed)
  }
  return { show: (n) => (bad.has(n) ? NAME_WITHHELD : printable(n)), withheld: bad.size };
}

// ---------- the block ----------

function assemble({ flagged, notes, head }) {
  const fixed = [...flagged.stop, ...flagged.flag, ...notes, ...head.top, ...head.bottom];
  const room = MAX_LINES - fixed.length;
  let files = head.files;
  if (files.length > room) files = [...files.slice(0, Math.max(0, room - 1)), `cut ${files.length - Math.max(0, room - 1)} line(s) of FILES`];
  return [...flagged.stop, ...flagged.flag, ...notes, ...head.top, ...files, ...head.bottom].slice(0, MAX_LINES);
}

function limitOutside(outside) {
  const lines = outside.slice(0, MAX_OUTSIDE).map((f) => `OUTSIDE ${f}`);
  return outside.length > MAX_OUTSIDE ? [...lines, `OUTSIDE +${outside.length - MAX_OUTSIDE} more file(s)`] : lines;
}

/** The whole report. Returns { exitCode, lines }. Throws UsageError (exit 2) or Error (a git problem, exit 2). */
export function buildReport({ lane, body = null, critic = null, ask = null, listRoot = null, cwd = process.cwd(), env = process.env }) {
  if (!lane) throw new UsageError('head-report needs --lane LANE');
  const top = gitIn(cwd)(['rev-parse', '--show-toplevel']).stdout.trim();
  const git = Object.assign(gitIn(top), { top });
  const head = git(['rev-parse', 'HEAD']).stdout.trim();
  const branch = git(['branch', '--show-current']).stdout.trim() || '(detached)';
  const net = fetchAndBehind(git, head);
  const files = net.baseMissing ? [] : diffFiles(git, head);
  const scanOf = (t) => scanText(t, listRoot);
  // No base ref: the checks that read fork/main do not run. A false "0 files" or "0 outside" would look like a pass.
  const list = net.baseMissing ? { source: 'unknown', outside: [], goHead: null, error: null }
    : lane.startsWith('re-') ? outsideFromProgram(lane, head, top, env) : outsideFromGoRow(lane, files, env);
  const go = net.baseMissing ? { kept: false, lines: [], error: null, notRun: true } : goLines(lane, head, top, env);
  const summary = summaryStep(top, head, branch, scanOf);
  // --text: a file that git treats as binary (a NUL byte, a -diff attribute) has no hunk without it, so its added lines would go unread.
  const diffScan = net.baseMissing ? { ran: false, hit: false, rules: [], hits: 0 } : scanOf(addedLines(git(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--text', `${FORK_MAIN}...${head}`]).stdout));
  const names = guardNames([...files.map((x) => x.file), ...list.outside, branch], scanOf);
  const pre = preflightStep(body, top, env);
  const criticLine = builderLine('CRITIC', critic, scanOf);
  const askLine = builderLine('ASK', ask, scanOf);
  const stop = [];
  const flag = [];
  const steps = [];
  if (net.fetchFailed) stop.push(`STOP git fetch fork failed (${net.detail}): the behind count is unknown and every check below used old refs`);
  else if (net.behind > 0) stop.push(`STOP ${net.behind} behind fork/main: take main by V7.10 (v710-check.mjs), push, then run head-report again`);
  if (list.error) flag.push(`FLAG ${list.error}`);
  flag.push(...limitOutside(list.outside.map(names.show)));
  if (names.withheld) flag.push(`FLAG file name withheld: ${names.withheld} path(s) hold a listed id, or the scan did not run`);
  steps.push(`  fetch ${net.fetchFailed ? 'FAIL' : 'PASS'} ${net.fetchFailed ? net.detail : `${net.behind} behind`}`);
  steps.push(`  go ${go.notRun ? 'NOT RUN: no fork/main ref' : go.error ? `ERROR ${go.error}` : go.lines[0] ?? 'no answer'}`);
  // A GO check that throws is a failed check, not a missing GO: an ordinary NO GO of a first head stays non-fatal.
  if (go.error) flag.push(`FLAG go check error: ${go.error}`);
  steps.push(`  summary ${summary.status} ${summary.detail}`);
  if (summary.status !== 'PASS') flag.push(`FLAG summary ${summary.status}: ${summary.detail}`);
  const scans = [['summary', summary.scan], ['diff', diffScan]].filter(([, s]) => s);
  for (const [name, s] of scans) {
    const text = !s.ran ? `scan ${name} FAIL did not run` : s.hit ? `scan ${name} FAIL (${scanWords(s)})` : `scan ${name} PASS`;
    steps.push(`  ${text}`);
    if (!s.ran || s.hit) flag.push(`FLAG ${text}`);
  }
  if (pre.ran) {
    const text = pre.ok ? 'preflight PASS' : `preflight FAIL ${pre.unreadable ? 'unreadable answer' : pre.failing.map((x) => x.step).join(', ')}`;
    steps.push(`  ${text}`);
    if (!pre.ok) flag.push(`FLAG ${text}`);
  }
  const notes = pre.ran ? [] : ['NOTE NOT RUN preflight: no body (pass --body <file>)'];
  const bottom = [];
  if (net.fetchFailed || net.behind > 0) bottom.push('STOPPED BECAUSE the head is not current with fork/main (see STOP)');
  for (const l of [criticLine, askLine]) if (l) { bottom.push(l.line); if (l.fail) flag.push(`FLAG ${l.line}`); }
  const sum = (k) => files.reduce((n, f) => n + f[k], 0);
  const goTop = go.kept ? go.lines.slice(0, 3) : [];
  const fileHead = list.source === 'unknown' ? ['FILES unknown: no fork/main ref to compare with']
    : list.source === 'none' ? ['FILES no file list yet: every changed file is listed'] : [`FILES go row ${list.goHead?.slice(0, 8) ?? 'list'}: ${list.outside.length} outside`];
  const headTop = [
    `HEAD ${head.slice(0, 8)} on ${names.show(branch)}, ${net.behind === null ? 'behind count unknown' : `${net.behind} behind fork/main`}`,
    net.baseMissing ? 'STAT unknown: no fork/main ref' : `STAT ${files.length} files, +${sum('add')} -${sum('del')}`,
    ...goTop, 'STEPS', ...steps, ...fileHead,
  ];
  const exitCode = stop.length || flag.length ? 1 : 0;
  const lines = assemble({ flagged: { stop, flag }, notes, head: { top: headTop, files: files.map((f) => `  +${f.add} -${f.del} ${names.show(f.file)}`), bottom } });
  if (!go.kept) writeHeadRow({ lane, head, files, exitCode, net, list, env, show: names.show });
  return { exitCode, lines };
}

function writeHeadRow({ lane, head, files, exitCode, net, list, env, show }) {
  writeRow({
    kind: 'head-report', lane, head, files: files.map((f) => show(f.file)), result: exitCode === 0 ? 'PASS' : 'FAIL',
    facts: { behind: net.behind, fetchFailed: net.fetchFailed, outside: list.outside.slice(0, 50).map(show), listSource: list.source },
    writer: 'head-report.mjs',
  }, { env });
}

// ---------- command line ----------

const FLAGS = new Set(['lane', 'body', 'critic', 'ask', 'list-root']);

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--') || !FLAGS.has(a.slice(2))) throw new UsageError(`unknown argument: ${a}`);
    if (i + 1 >= argv.length) throw new UsageError(`${a} needs a value`);
    opts[a.slice(2)] = argv[i + 1];
    i += 1;
  }
  return opts;
}

export function main(argv = process.argv.slice(2), env = process.env) {
  try {
    const o = parseArgs(argv);
    const r = buildReport({ lane: o.lane, body: o.body ?? null, critic: o.critic ?? null, ask: o.ask ?? null, listRoot: o['list-root'] ?? null, env });
    console.log(r.lines.join('\n'));
    return r.exitCode;
  } catch (err) {
    console.error(`head-report: ${printable(err.message)}`);
    if (err instanceof UsageError) console.error('usage: node scripts/coordination/head-report.mjs --lane LANE [--body <file>] [--critic <text>] [--ask <text>] [--list-root <dir>]');
    return 2;
  }
}

const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) process.exitCode = main();
