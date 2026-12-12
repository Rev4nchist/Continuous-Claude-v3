// The opc ruff and mypy ratchet (card guards-wire-ci). Each test runs the real script on report files in a temp folder.
// Run: node --test scripts/ratchets/opc-lint-ratchet.test.mjs
// Failure modes:
//   LR1 a planted finding (a new file+code, or one more of a known one) passes
//   LR2 a fixed finding stays in the baseline, so it can come back unseen
//   LR3 the baseline grows, or its checked-files floor falls, against the base branch
//   LR4 the tool checked nothing, or stopped early, and the gate passes
//   LR5 a Windows path and a Linux path give two different keys
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'opc-lint-ratchet.mjs');

function run({ tool, report, baseline, prev, prevPath, files = 3, tracked }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'opc-lint-'));
  try {
    const at = (name, text) => { const p = path.join(dir, name); writeFileSync(p, text); return p; };
    const args = [SCRIPT, '--tool', tool, '--root', dir, '--report', at('report', report), '--baseline', at('base.json', JSON.stringify(baseline))];
    if (prev) args.push('--prev', at('prev.json', JSON.stringify(prev)));
    if (prevPath) args.push('--prev', path.join(dir, prevPath));
    if (tool === 'ruff') args.push('--files', at('files.txt', Array.from({ length: files }, (_, i) => path.join(dir, `f${i}.py`)).join('\n')));
    // The tracked list: the .py files that git holds under opc, as paths relative to the opc folder.
    if (tool === 'ruff') args.push('--tracked', at('tracked.txt', (tracked ?? Array.from({ length: files }, (_, i) => `f${i}.py`)).join('\n')));
    // ruff writes absolute paths: the report tokens {root} become the temp root.
    writeFileSync(path.join(dir, 'report'), report.replaceAll('{root}', dir.replaceAll('\\', '\\\\')));
    const r = spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const base = (entries, minChecked = 3) => ({ minChecked, count: Object.values(entries).reduce((a, n) => a + n, 0), entries });
const ruff = (...found) => JSON.stringify(found.map(([file, code]) => ({ filename: `{root}/${file}`, code })));
const mypyLine = (file, code) => `${file}:3: error: something is wrong  [${code}]`;
const mypy = (lines, checked = 3) => [...lines, lines.length ? `Found ${lines.length} errors in 1 file (checked ${checked} source files)` : `Success: no issues found in ${checked} source files`].join('\n');

test('LR1: the baseline findings pass; a new key and a higher count fail', () => {
  const baseline = base({ 'a.py::F401': 1 });
  assert.equal(run({ tool: 'ruff', report: ruff(['a.py', 'F401']), baseline }).code, 0);
  const fresh = run({ tool: 'ruff', report: ruff(['a.py', 'F401'], ['b.py', 'E722']), baseline });
  assert.equal(fresh.code, 1);
  assert.match(fresh.out, /NEW: b\.py::E722/);
  assert.match(run({ tool: 'ruff', report: ruff(['a.py', 'F401'], ['a.py', 'F401']), baseline }).out, /NEW: a\.py::F401 \(2, baseline 1\)/);
});

test('LR2: a finding that is gone must leave the baseline', () => {
  const r = run({ tool: 'ruff', report: ruff(), baseline: base({ 'a.py::F401': 1 }) });
  assert.equal(r.code, 1);
  assert.match(r.out, /FIXED: a\.py::F401/);
});

test('LR3: the baseline may only shrink against the base branch', () => {
  const report = ruff(['a.py', 'F401'], ['b.py', 'E722']);
  const grown = run({ tool: 'ruff', report, baseline: base({ 'a.py::F401': 1, 'b.py::E722': 1 }), prev: base({ 'a.py::F401': 1 }) });
  assert.equal(grown.code, 1);
  assert.match(grown.out, /GREW: b\.py::E722/);
  const lowered = run({ tool: 'ruff', report: ruff(['a.py', 'F401']), baseline: base({ 'a.py::F401': 1 }, 2), prev: base({ 'a.py::F401': 1 }, 3) });
  assert.equal(lowered.code, 1);
  assert.match(lowered.out, /FLOOR LOWERED/);
});

test('LR4: too few checked files, no summary line and an early stop all fail', () => {
  assert.match(run({ tool: 'ruff', report: ruff(), baseline: base({}), files: 2 }).out, /CHECKED FLOOR/);
  assert.match(run({ tool: 'mypy', report: mypy([], 2), baseline: base({}) }).out, /CHECKED FLOOR/);
  assert.match(run({ tool: 'mypy', report: '', baseline: base({}) }).out, /did not finish/);
  const stopped = 'numpy/__init__.pyi:7: error: Type statement  [syntax]\nFound 1 error in 1 file (errors prevented further checking)';
  assert.equal(run({ tool: 'mypy', report: stopped, baseline: base({ 'numpy/__init__.pyi::syntax': 1 }) }).code, 1);
  assert.equal(run({ tool: 'mypy', report: mypy([]), baseline: base({}) }).code, 0);
});

test('LR5: backslash and slash paths are one key', () => {
  const baseline = base({ 'src/a.py::arg-type': 1 });
  assert.equal(run({ tool: 'mypy', report: mypy([mypyLine('src\\a.py', 'arg-type')]), baseline }).code, 0);
  assert.equal(run({ tool: 'mypy', report: mypy([mypyLine('src/a.py', 'arg-type')]), baseline }).code, 0);
});

test('LR6: a --prev file that is not there is not checked, never a silent skip of the shrink check', () => {
  const r = run({ tool: 'ruff', report: ruff(), baseline: base({}), prevPath: 'no-such-base.json' });
  assert.equal(r.code, 1);
  assert.match(r.out, /not checked: .*no-such-base\.json/);
});

test('LR7: a tracked file that ruff did not check fails, so an ignore file cannot hide new Python', () => {
  const baseline = base({});
  const all = run({ tool: 'ruff', report: ruff(), baseline, tracked: ['f0.py', 'f1.py', 'f2.py'] });
  assert.equal(all.code, 0, all.out);
  const hidden = run({ tool: 'ruff', report: ruff(), baseline, tracked: ['f0.py', 'f1.py', 'f2.py', 'scripts/new/hidden.py'] });
  assert.equal(hidden.code, 1);
  assert.match(hidden.out, /UNCHECKED: scripts\/new\/hidden\.py/);
});

test('LR8: an empty tracked list is not checked, never a pass', () => {
  const r = run({ tool: 'ruff', report: ruff(), baseline: base({}), tracked: [] });
  assert.equal(r.code, 1);
  assert.match(r.out, /not checked: the tracked list is empty/);
});
