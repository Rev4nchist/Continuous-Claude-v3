// Card prepr-rerun-alone: after a node --test gate FAILs, run each failed file alone once.
// All pass alone: FLAKE, the gate is PASS and names each file. Any fail alone: REAL, the gate stays FAIL.
// Seat ruling 2026-12-08: one rerun only. Anything unclear stays FAIL with no rerun (a time-out, a start error, an env or post-check FAIL,
// no named file, more failures counted than named, a cancelled test, more than RERUN_MAX_FILES files). vitest gates are never rerun:
// their retry and flake ledger rule stays as it is.
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';

export const RERUN_MAX_FILES = 3;
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const NOT_OK = /^\s*not ok \d+ - (.*?)\s*$/;
const DIRECTIVE = /\s#\s*(?:SKIP|TODO)\b/i;
const NEXT = /^\s*(?:(?:not )?ok \d+ |# Subtest:)/;
const LOCATION = /^\s*location:\s*'(.+):\d+:\d+'\s*$/;
const TEST_FILE = /\.test\.[cm]?[jt]s$/;

const textOf = (r) => `${r.stdout ?? ''}\n${r.stderr ?? ''}`.replace(ANSI, '');
const real = (p) => { try { return realpathSync.native(p); } catch { return p; } };

/** The last top-level "# <name> N" count of a TAP output, or null. */
function countOf(lines, name) {
  const found = lines.map((l) => new RegExp(`^# ${name} (\\d+)$`).exec(l)).filter(Boolean).at(-1);
  return found ? Number(found[1]) : null;
}

/** The location path of each failure line (null when a failure has none), in output order. SKIP and TODO lines are no failures. */
function failureLocations(lines) {
  return lines.flatMap((line, i) => {
    const t = NOT_OK.exec(line);
    if (!t || DIRECTIVE.test(t[1])) return [];
    const end = lines.findIndex((l, j) => j > i && NEXT.test(l));
    const loc = lines.slice(i + 1, end === -1 ? undefined : end).map((l) => LOCATION.exec(l)).find(Boolean);
    return [loc ? loc[1].replace(/\\\\/g, '\\') : null];
  });
}

/** The failed test files of a TAP output as absolute paths, or { reason } when a rerun would not be safe. */
export function failedFiles(output, root) {
  const lines = String(output ?? '').replace(ANSI, '').split(/\r?\n/);
  const fail = countOf(lines, 'fail');
  if (fail === null) return { reason: 'the output has no summary line' };
  if (countOf(lines, 'cancelled')) return { reason: 'a test was cancelled' };
  const locations = failureLocations(lines);
  if (locations.length === 0) return { reason: 'no failing test line is named' };
  if (locations.length < fail) return { reason: `the runner counts ${fail} failure(s) and names ${locations.length}` };
  if (locations.includes(null)) return { reason: 'a failure names no file' };
  const base = real(root);
  const files = [...new Set(locations.map((l) => real(path.resolve(root, l))))];
  const bad = files.find((f) => !TEST_FILE.test(f) || !existsSync(f) || path.relative(base, f).startsWith('..') || path.isAbsolute(path.relative(base, f)));
  if (bad) return { reason: `${path.basename(bad)} is not a test file of this checkout` };
  if (files.length > RERUN_MAX_FILES) return { reason: `${files.length} files failed (limit ${RERUN_MAX_FILES})` };
  return { files, base };
}

const passedAlone = (r) => {
  if (r.timedOut || r.error || r.status !== 0) return false;
  const lines = textOf(r).split(/\r?\n/);
  return countOf(lines, 'tests') > 0 && countOf(lines, 'fail') === 0 && !countOf(lines, 'cancelled');
};

const flakeNote = (name) => `FLAKE ${name} - failed in the suite, passed alone`;

/** `first` is the runGate result. Returns it unchanged, with a "no rerun" note, or turned into a FLAKE PASS or a REAL FAIL. */
export async function rerunAlone({ gate, first, root, exec, log = () => {} }) {
  if (first.status !== 'FAIL' || gate.cmd !== 'node' || gate.args[0] !== '--test') return first;
  // Only a plain non-zero exit: a time-out, a start error, an ENV line and a post-check FAIL have another detail text.
  if (!/^exit \d+: /.test(first.detail)) return first;
  const found = failedFiles(first.output, root);
  if (found.reason) return { ...first, notes: [...first.notes, `no rerun alone: ${found.reason}`] };
  const cwd = path.join(root, gate.cwd);
  const flaky = [];
  const broken = [];
  let output = first.output;
  for (const file of found.files) {
    const name = path.relative(found.base, file).replace(/\\/g, '/');
    log(`pre-pr: gate ${gate.id} failed; running ${name} alone`);
    const args = [...gate.args.filter((a) => a.startsWith('-')), path.relative(real(cwd), file).replace(/\\/g, '/')];
    const r = await exec({ id: gate.id, cmd: gate.cmd, args, cwd, timeoutMs: gate.timeoutMs, root });
    (passedAlone(r) ? flaky : broken).push(name);
    output += `\n---------- alone: ${name} ----------\n${textOf(r)}`;
  }
  const names = first.notes.filter((n) => n.startsWith('failing: '));
  const flakes = flaky.length ? { flakes: flaky } : {};
  if (broken.length === 0) {
    return { ...first, ...flakes, output, status: 'PASS', detail: `FLAKE ${flaky.join(', ')} (passed alone; the suite run said ${first.detail})`, notes: [...flaky.map(flakeNote), ...names] };
  }
  return { ...first, ...flakes, output, detail: `REAL ${broken.join(', ')} (failed alone too); ${first.detail}`, notes: [...flaky.map(flakeNote), ...first.notes] };
}
