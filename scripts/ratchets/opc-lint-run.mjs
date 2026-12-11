#!/usr/bin/env node
/**
 * opc-lint-run.mjs: run ruff or mypy on opc and judge the result with opc-lint-ratchet.mjs (card guards-wire-ci).
 * CI and pre-pr call this one command, so the two run the same tool on the same scope.
 *
 * The tool comes from opc/.venv (the uv.lock version), never from a download: this checkout first, then the primary
 * checkout (a worktree has no venv of its own). ruff checks all of opc; mypy checks opc/src for Python 3.12, the
 * version the opc CI job installs.
 *
 * ruff gets the .py files that git tracks under opc as explicit arguments, and the ratchet fails on a tracked file ruff did not check.
 *
 * Usage: node scripts/ratchets/opc-lint-run.mjs --tool ruff|mypy [--prev <base-branch baseline>] [--record <out.json>]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const OPC = path.join(ROOT, 'opc');
const PYTHON_VERSION = '3.12';

const argv = process.argv.slice(2);
const valueOf = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const tool = valueOf('--tool');
const prev = valueOf('--prev');

function fail(message) {
  console.error(`opc-lint-run: ${message}`);
  process.exit(1);
}
if (tool !== 'ruff' && tool !== 'mypy') fail('usage: --tool ruff|mypy [--prev <baseline>]');
// A --prev with no value must not turn the shrink check off in silence.
if (argv.includes('--prev') && (!prev || prev.startsWith('--'))) fail('--prev needs a baseline file');

function primaryRoot() {
  const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? path.dirname(r.stdout.trim()) : null;
}

/** The venv folder that holds the tool, as { exe, python }, or null. */
function venvTool() {
  for (const root of [ROOT, primaryRoot()].filter(Boolean)) {
    for (const [dir, ext] of [['Scripts', '.exe'], ['bin', '']]) {
      const at = (name) => path.join(root, 'opc', '.venv', dir, `${name}${ext}`);
      if (existsSync(at(tool))) return { exe: at(tool), python: at('python') };
    }
  }
  return null;
}

const found = venvTool();
if (!found) fail(`ENV: no ${tool} in opc/.venv of this checkout or the primary checkout. Run: uv sync --frozen --extra dev, in opc.`);

const run = (args) => {
  const r = spawnSync(found.exe, args, { cwd: OPC, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  // Exit 0 and 1 are results. Anything else is a crash: say why, the ratchet then calls the run not checked.
  if (r.status !== 0 && r.status !== 1) process.stderr.write(`opc-lint-run: ${tool} exit ${r.status}: ${r.error?.message ?? r.stderr ?? ''}\n`);
  return r;
};
// The version in the log shows a gap between this venv and the uv.lock of the branch.
console.log(`opc-lint-run: ${(run(['--version']).stdout ?? 'no version output').trim()}`);
const work = mkdtempSync(path.join(tmpdir(), 'opc-lint-run-'));
const save = (name, text) => {
  const file = path.join(work, name);
  writeFileSync(file, text ?? '');
  return file;
};

/** The .py files git tracks under opc, relative to opc. Ruff finds files by its own rules and skips a tracked file that an ignore pattern matches. */
function trackedPython() {
  const r = spawnSync('git', ['ls-files', '-z', '--', 'opc/*.py', 'opc/*.pyi', 'opc/*.ipynb'], { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) fail(`not checked: git ls-files exit ${r.status}: ${r.stderr ?? r.error?.message ?? ''}`);
  // A tracked file deleted in the working tree is not a file to lint.
  return r.stdout.split('\0').filter(Boolean).map((f) => f.slice('opc/'.length)).filter((f) => existsSync(path.join(OPC, f)));
}

let code = 1;
try {
  // --record writes a new baseline instead of judging against one.
  const record = valueOf('--record');
  const args = ['--tool', tool, '--root', OPC, ...(record ? ['--record', path.resolve(record)] : ['--baseline', path.join(HERE, `opc-${tool}-baseline.json`)])];
  if (tool === 'ruff') {
    // Explicit files, so an ignore pattern cannot hide one; --force-exclude keeps the exclude settings of the ruff config.
    const tracked = trackedPython();
    const check = run(['check', ...tracked, '--no-cache', '--force-exclude', '--output-format=json']);
    const files = run(['check', ...tracked, '--no-cache', '--force-exclude', '--show-files']);
    args.push('--report', save('ruff.json', check.stdout), '--files', save('files.txt', files.stdout), '--tracked', save('tracked.txt', tracked.join('\n')));
  } else {
    const check = run(['src', '--no-incremental', '--python-version', PYTHON_VERSION, '--python-executable', found.python]);
    args.push('--report', save('mypy.txt', check.stdout));
  }
  if (prev) args.push('--prev', path.resolve(prev));
  code = spawnSync(process.execPath, [path.join(HERE, 'opc-lint-ratchet.mjs'), ...args], { stdio: 'inherit', windowsHide: true }).status ?? 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exit(code);
