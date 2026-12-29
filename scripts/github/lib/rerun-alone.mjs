// Card prepr-rerun-alone: after a node --test gate FAILs, run each failed file alone once.
// All pass alone: FLAKE, the gate is PASS and names each file. Any fail alone: REAL, the gate stays FAIL.
// Seat ruling 2026-12-08: one rerun only. Anything unclear stays FAIL with no rerun (a time-out, a start error, an env or post-check FAIL,
// no named file, a file whose failure names no test, more failures counted than named, a cancelled test, an unknown flag shape,
// more than RERUN_MAX_FILES files).
// vitest gates are never rerun: their retry and flake ledger rule stays as it is.
// Counsel 2026-12-08: a file passed alone only when each test that failed in it is seen passing there, and the reruns have a time cap.
// A cases file is one name in the flakes list and the flake ledger, whatever row failed; its shards past the file cap read as REAL.
import { readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

export const RERUN_MAX_FILES = 3;
const MIN = 60_000;
/** One alone run gets at most fileMs (a cases file: totalMs); all alone runs of one gate get at most totalMs. A file past a cap is REAL. */
export const RERUN_LIMITS = { fileMs: 5 * MIN, totalMs: 10 * MIN };
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const NOT_OK = /^\s*not ok \d+ - (.*?)\s*$/;
const OK = /^\s*ok \d+ - (.*?)\s*$/;
const DIRECTIVE = /\s#\s*(?:SKIP|TODO)\b/i;
const NEXT = /^\s*(?:(?:not )?ok \d+ |# Subtest:)/;
const LOCATION = /^\s*location:\s*'(.+):\d+:\d+'\s*$/;
const SUITE = /^\s*type:\s*'suite'\s*$/;
const FAILURE_TYPE = /^\s*failureType:\s*'(\w+)'\s*$/;
const BLOCK_KEY = /^(\s*)[\w-]+:\s*\|-?\s*$/;
const TEST_FILE = /\.test\.[cm]?[jt]s$/;
const FLAG = /^--test$|^--[\w-]+=/;

const textOf = (r) => `${r.stdout ?? ''}\n${r.stderr ?? ''}`.replace(ANSI, '');
const real = (p) => { try { return realpathSync.native(p); } catch { return p; } };
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

const CASES_FILE = /\.cases\.mjs$/;
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The shard test files that import a cases file (x.cases.mjs: x-shard-<n>.test.mjs beside it). TAP names the cases file, and it is no test file. */
function shardsOf(file) {
  if (!CASES_FILE.test(file)) return [];
  const shard = new RegExp(`^${literal(path.basename(file).replace(CASES_FILE, ''))}-shard-\\d+\\.test\\.mjs$`);
  const dir = path.dirname(file);
  try { return readdirSync(dir).filter((n) => shard.test(n)).sort().map((n) => path.join(dir, n)).filter(isFile); } catch { return []; }
}

/** The TAP lines without the bodies of YAML "|-" blocks: an error text can hold lines that look like results. */
function tapLines(text) {
  let indent = null;
  return String(text ?? '').replace(ANSI, '').split(/\r?\n/).filter((line) => {
    if (indent !== null && (line.trim() === '' || line.search(/\S/) > indent)) return false;
    const key = BLOCK_KEY.exec(line);
    indent = key ? key[1].length : null;
    return true;
  });
}

/**
 * Card node-gate-tap-fail: node v22.13.1 exits 0 when only a describe() body or an after() hook throws. The TAP output then holds a top-level
 * "not ok" line and "# fail 0". The reason text of the first failure a gate must not pass on the exit code alone, or null.
 * A top-level result line has no indent: nested lines and the bodies of "|-" error blocks (tapLines) are not results. SKIP and TODO lines are no failures.
 */
export function tapFailure(output) {
  const lines = tapLines(output);
  const bad = lines.find((l) => /^not ok \d+ /.test(l) && !DIRECTIVE.test(l));
  if (bad) return `a top-level result line says "${bad.trim().slice(0, 120)}"`;
  const fail = countOf(lines, 'fail');
  return fail !== null && fail > 0 ? `the runner counts ${fail} failure(s)` : null;
}

/** The last top-level "# <name> N" count of a TAP output, or null. */
function countOf(lines, name) {
  const found = lines.map((l) => new RegExp(`^# ${name} (\\d+)$`).exec(l)).filter(Boolean).at(-1);
  return found ? Number(found[1]) : null;
}

/** Each failure line: its test name, its location path (or null) and whether it is a describe() row. SKIP and TODO lines are no failures. */
function failureRows(lines) {
  return lines.flatMap((line, i) => {
    const t = NOT_OK.exec(line);
    if (!t || DIRECTIVE.test(t[1])) return [];
    const end = lines.findIndex((l, j) => j > i && NEXT.test(l));
    const block = lines.slice(i + 1, end === -1 ? undefined : end);
    const loc = block.map((l) => LOCATION.exec(l)).find(Boolean);
    const type = block.map((l) => FAILURE_TYPE.exec(l)).find(Boolean);
    return [{ name: t[1], location: loc ? loc[1].replace(/\\\\/g, '\\') : null, suite: block.some((l) => SUITE.test(l)), failureType: type ? type[1] : null }];
  });
}

/**
 * The failed test files of a TAP output: { files, base, names } (names: file -> the test names that failed in it), or { reason } when a
 * rerun would not be safe. A describe() row keeps its file in the set, but node does not count it in "# fail", so it names no failure:
 * a file with such rows only means no rerun.
 */
export function failedFiles(output, root) {
  const lines = tapLines(output);
  const fail = countOf(lines, 'fail');
  if (fail === null) return { reason: 'the output has no summary line' };
  if (countOf(lines, 'cancelled')) return { reason: 'a test was cancelled' };
  const rows = failureRows(lines);
  if (rows.length === 0) return { reason: 'no failing test line is named' };
  const leaves = rows.filter((r) => !r.suite).length;
  if (leaves < fail) return { reason: `the runner counts ${fail} failure(s) and names ${leaves}` };
  if (rows.some((r) => r.location === null)) return { reason: 'a failure names no file' };
  const base = real(root);
  const names = new Map();
  for (const row of rows) {
    const file = real(path.resolve(root, row.location));
    names.set(file, [...(names.get(file) ?? []), ...(row.suite ? [] : [row.name])]);
  }
  const files = [...names.keys()];
  // A file with describe() rows only has no name to look for in the alone run, and node exits 0 on such a failure.
  const unnamed = files.find((f) => names.get(f).length === 0);
  if (unnamed) return { reason: `${path.basename(unnamed)} has a failure that names no test` };
  // CodeRabbit at 7db18715: a describe body or a hook that throws is a failure of its own, also beside a named leaf failure.
  // The alone run would pass the leaf and node exits 0 on the suite failure. A describe() row that only wraps a failed leaf
  // has the failure type subtestsFailed and stays eligible.
  const ownSuite = new Set(rows.filter((r) => r.suite && r.failureType !== 'subtestsFailed').map((r) => real(path.resolve(root, r.location))));
  const mixed = files.find((f) => ownSuite.has(f));
  if (mixed) return { reason: `${path.basename(mixed)} has a suite failure (a describe body or a hook) beside a named test failure` };
  const outside = (f) => { const rel = path.relative(base, f); return rel.startsWith('..') || path.isAbsolute(rel); };
  const bad = files.find((f) => !isFile(f) || outside(f) || !(TEST_FILE.test(f) || shardsOf(f).length > 0));
  if (bad) return { reason: `${path.basename(bad)} is not a test file of this checkout` };
  if (files.length > RERUN_MAX_FILES) return { reason: `${files.length} files failed (limit ${RERUN_MAX_FILES})` };
  return { files, base, names };
}

/** True only when the alone run really ran the tests that failed: exit 0, passes counted, and each failed name seen as a plain "ok". */
function passedAlone(r, failedNames) {
  if (r.timedOut || r.error || r.status !== 0) return false;
  const lines = tapLines(r.stdout); // stdout only: the counts are the runner's own
  if (!(countOf(lines, 'tests') > 0 && countOf(lines, 'pass') > 0 && countOf(lines, 'fail') === 0) || countOf(lines, 'cancelled')) return false;
  const passed = lines.map((l) => OK.exec(l)?.[1]).filter((n) => n !== undefined && !DIRECTIVE.test(n));
  // Every result line of the alone run, with a SKIP or TODO directive cut off: a failed name that also names another line is ambiguous.
  const results = lines.map((l) => (OK.exec(l) ?? NOT_OK.exec(l))?.[1]).filter((n) => n !== undefined).map((n) => n.replace(DIRECTIVE, ''));
  const times = (list, name) => list.filter((n) => n === name).length;
  return failedNames.every((n) => times(passed, n) >= times(failedNames, n) && times(results, n) === times(passed, n));
}

const flakeNote = (name) => `FLAKE ${name} - failed in the suite, passed alone`;
const noRerun = (first, reason) => ({ ...first, notes: [...first.notes, `no rerun alone: ${reason}`] });

/** `first` is the runGate result. Returns it unchanged, with a "no rerun" note, or turned into a FLAKE PASS or a REAL FAIL. */
export async function rerunAlone({ gate, first, root, exec, log = () => {}, limits = RERUN_LIMITS }) {
  if (first.status !== 'FAIL' || gate.cmd !== 'node' || gate.args[0] !== '--test') return first;
  // Only a plain non-zero exit: a time-out, a start error, an ENV line and a post-check FAIL have another detail text.
  if (!/^exit \d+: /.test(first.detail)) return first;
  const flags = gate.args.filter((a) => a.startsWith('-'));
  const odd = flags.find((a) => !FLAG.test(a)); // "--name value" would lose its value, or take the file as its value
  if (odd) return noRerun(first, `the flag ${odd} is not in the --key=value form`);
  const found = failedFiles(first.output, root);
  if (found.reason) return noRerun(first, found.reason);
  const cwd = path.join(root, gate.cwd);
  const flaky = [];
  const broken = [];
  let output = first.output;
  const started = Date.now();
  for (const file of found.files) {
    const name = path.relative(found.base, file).replace(/\\/g, '/');
    const left = limits.totalMs - (Date.now() - started);
    if (left <= 0) {
      broken.push(name);
      output += `\n---------- alone: ${name} ----------\nnot run: the time cap of the alone runs of this gate is used up\n`;
      continue;
    }
    log(`pre-pr: gate ${gate.id} failed; running ${name} alone`);
    const fromCwd = (f) => path.relative(real(cwd), f).replace(/\\/g, '/');
    // A cases file runs through all its shards at once, each one whole: a row that fails only after an earlier row of its
    // shard must fail here too. A name filter would skip that earlier row and read the failure as a FLAKE.
    const shards = shardsOf(file);
    const args = [...flags, ...(shards.length ? shards : [file]).map(fromCwd)];
    const cap = shards.length ? limits.totalMs : limits.fileMs; // whole shards take longer than one test file (331 s for one of pre-pr, under load)
    const r = await exec({ id: gate.id, cmd: gate.cmd, args, cwd, timeoutMs: Math.min(gate.timeoutMs ?? cap, cap, left), root });
    (passedAlone(r, found.names.get(file)) ? flaky : broken).push(name);
    output += `\n---------- alone: ${name} ----------\n${textOf(r)}`;
  }
  // The error text stays with the names: the flake ledger can turn this PASS into a FAIL, and the gate log cuts the middle of a long output.
  const names = first.notes.filter((n) => n.startsWith('failing: ') || n.startsWith('error: '));
  const flakes = flaky.length ? { flakes: flaky } : {};
  if (broken.length === 0) {
    return { ...first, ...flakes, output, status: 'PASS', detail: `FLAKE ${flaky.join(', ')} (passed alone; the suite run said ${first.detail})`, notes: [...flaky.map(flakeNote), ...names] };
  }
  return { ...first, ...flakes, output, detail: `REAL ${broken.join(', ')} (failed alone too); ${first.detail}`, notes: [...flaky.map(flakeNote), ...first.notes] };
}
