// Tests for scripts/factory/factory-init.mjs (card factory-repo-config, part B): one init step that sets a new app repo's config.
// Every row builds a scratch git repo in the OS temp folder. Nothing touches the network, GitHub, the lane board or the live registry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planInit, applyInit, FILES } from './factory-init.mjs';
import * as FI from './factory-init.mjs';
import { bandOf } from '../github/review-router.mjs';
import { appGatesOf, checkGit, makeGit } from '../github/pre-pr.mjs';
import { appContractOf } from '../github/review-status.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, 'factory-init.mjs');
const REPO_ROOT = path.resolve(HERE, '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-init-'));
let n = 0;

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
/** A scratch app repo: one commit on main, a package.json with a test script. */
function scratchRepo(extra = {}) {
  const dir = path.join(tmp, `app${n += 1}`);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'scratch@example.invalid');
  git(dir, 'config', 'user.name', 'scratch');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'scratch-app', scripts: { test: 'node --test' }, ...extra }, null, 2));
  fs.writeFileSync(path.join(dir, 'README.md'), '# scratch\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}
const cli = (args, opts = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', windowsHide: true, ...opts });
const snapshot = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => !String(f).startsWith('.git')).sort().join('\n');

test('FI1: a dry run (the default) writes nothing and prints the plan, the files and each step that needs Dave', () => {
  const dir = scratchRepo();
  const before = snapshot(dir);
  const r = cli(['--repo', dir, '--name', 'rev4nchist/scratch-app']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(snapshot(dir), before, 'the dry run wrote a file');
  assert.equal(git(dir, 'status', '--porcelain'), '');
  for (const f of FILES) assert.ok(r.stdout.includes(f), `the plan names ${f}`);
  assert.match(r.stdout, /DRY RUN/);
  assert.match(r.stdout, /needs Dave's tap/);
  assert.match(r.stdout, /gh api .*branches\/main\/protection/);
  assert.match(r.stdout, /project register/);
  assert.match(r.stdout, /land-pr\.ps1 .*-Repo rev4nchist\/scratch-app/);
});

test('FI2: --apply writes the config, the commit hook, the CI files and the ignore lines, and sets core.hooksPath in the target repo only', () => {
  const dir = scratchRepo();
  const r = cli(['--repo', dir, '--name', 'rev4nchist/scratch-app', '--apply']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const f of FILES) assert.ok(fs.existsSync(path.join(dir, f)), `${f} was not written`);
  assert.equal(git(dir, 'config', '--local', 'core.hooksPath'), '.githooks');
  const hook = fs.readFileSync(path.join(dir, '.githooks', 'pre-commit'), 'utf8');
  assert.match(hook, /^#!\/bin\/sh/);
  assert.match(hook, /gitleaks/);
  assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /^\.claude\/cache\/$/m);
  const ci = fs.readFileSync(path.join(dir, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(ci, /pull_request/);
  assert.match(ci, /node --test/);
  assert.match(fs.readFileSync(path.join(dir, '.github', 'workflows', 'gitleaks.yml'), 'utf8'), /gitleaks/);
});

test('FI3: the written config is valid for pre-pr app mode and routes a first PR: a migration is CRITICAL, a README is LOW, a workflow file is not LOW', () => {
  const dir = scratchRepo();
  assert.equal(cli(['--repo', dir, '--name', 'rev4nchist/scratch-app', '--apply']).status, 0);
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'review-router.config.json'), 'utf8'));
  const { gates, problems } = appGatesOf(cfg);
  assert.deepEqual(problems, []);
  assert.ok(gates.length >= 1, 'at least one app gate');
  assert.deepEqual(gates.map((g) => [g.cmd, g.args]), [['node', ['--test']]]);
  assert.equal(bandOf(['db/migrations/001_init.sql'], cfg).band, 'CRITICAL');
  assert.equal(bandOf(['README.md'], cfg).band, 'LOW');
  assert.notEqual(bandOf(['.github/workflows/ci.yml'], cfg).band, 'LOW');
  assert.equal(cfg.pre_pr.summary_mode, 'fail');
});

test('FI4: a second --apply changes nothing; a file that exists and differs is kept unless --force', () => {
  const dir = scratchRepo();
  assert.equal(cli(['--repo', dir, '--apply']).status, 0);
  git(dir, 'add', '-A');
  // This commit only records the generated files. It does not test the hook, so it must not need gitleaks on the PATH (CLI finding 6).
  git(dir, '-c', `core.hooksPath=${path.join(tmp, 'no-hooks')}`, 'commit', '-q', '-m', 'factory init');
  const again = cli(['--repo', dir, '--apply']);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.equal(git(dir, 'status', '--porcelain'), '', 'a second apply changed a file');
  assert.match(again.stdout, /unchanged/);
  const hookFile = path.join(dir, '.githooks', 'pre-commit');
  fs.writeFileSync(hookFile, '#!/bin/sh\n# my own hook\n');
  const kept = cli(['--repo', dir, '--apply']);
  assert.equal(kept.status, 0, kept.stdout + kept.stderr);
  assert.match(kept.stdout, /pre-commit: kept \(differs/);
  assert.match(fs.readFileSync(hookFile, 'utf8'), /my own hook/);
  assert.equal(cli(['--repo', dir, '--apply', '--force']).status, 0);
  assert.match(fs.readFileSync(hookFile, 'utf8'), /gitleaks/);
});

test('FI5: the CCv3 repo, a folder that is not a git repo and the home folder are refused with exit 1 and no write', () => {
  const notGit = path.join(tmp, 'plain');
  fs.mkdirSync(notGit, { recursive: true });
  const cases = [[REPO_ROOT, /CCv3/], [notGit, /not a git repo/], [os.homedir(), /home folder|not a git repo/]];
  for (const [target, why] of cases) {
    const r = cli(['--repo', target, '--apply']);
    assert.equal(r.status, 1, `${target}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout + r.stderr, why);
  }
  assert.equal(fs.existsSync(path.join(notGit, 'review-router.config.json')), false);
});

test('FI6: apply runs git config only. The steps for Dave (gh, lane.mjs register, the contract, the land command) are printed and never run', () => {
  const dir = scratchRepo();
  const plan = planInit({ root: dir, name: 'rev4nchist/scratch-app' });
  assert.deepEqual(plan.printOnly.map((p) => p.id), ['branch-rule', 'register', 'contract', 'land-flags'], 'the steps for Dave, and no install of a review bot');
  for (const p of plan.printOnly) assert.ok(p.dave === true && typeof p.command === 'string', `${p.id} is marked for Dave's tap`);
  const calls = [];
  const runner = (cwd, ...args) => { calls.push(args); return { status: 0, stdout: '', stderr: '' }; };
  applyInit(plan, { git: runner, force: false });
  const verbs = [...new Set(calls.map((a) => a[0]))];
  assert.ok(verbs.every((v) => ['config', 'rev-parse'].includes(v)), `git verbs used: ${verbs.join(', ')}`);
  assert.ok(!calls.some((a) => /gh|lane|greptile|coderabbit/i.test(a.join(' '))), 'a Dave step was run');
});

// Card factory-repo-contract (audit T1, E1): the printed land command names the app remote, and the contract block is printed for Dave.
test('FI-C1: the printed land command names -Remote origin and the CCv3 land script', () => {
  const dir = scratchRepo();
  const plan = planInit({ root: dir, name: 'rev4nchist/scratch-app' });
  const land = plan.printOnly.find((p) => p.id === 'land-flags');
  assert.match(land.command, /-Remote origin\b/);
});

// Card app-one-click: the printed steps of one app pull request ask for one click. The change that breaks it: the ready question comes back, or the ready
// step stands before the Land question (then the gate has no tap to read).
test('FI-P1: the printed pull request steps hold one question, the Land question, and it stands before the ready step', () => {
  const dir = scratchRepo();
  const plan = planInit({ root: dir, name: 'Rev4nchist/Scratch-App' });
  const steps = plan.pullRequestSteps;
  assert.ok(Array.isArray(steps) && steps.length >= 5, 'the plan holds the steps');
  const at = (re) => steps.findIndex((s) => re.test(s));
  assert.ok(at(/pulls -X POST -F draft=true .*-F base=main/) >= 0, steps.join('\n'));
  assert.ok(at(/pulls -X POST/) < at(/ship-ask\.mjs land --pr <N> --repo rev4nchist\/scratch-app --json/), 'the draft opens first');
  assert.ok(at(/ship-ask\.mjs land/) < at(/gh pr ready <N> -R rev4nchist\/scratch-app/), 'the Land question stands before the ready step');
  assert.ok(at(/gh pr ready/) < at(/land-pr\.ps1 -Pr <N> -Repo Rev4nchist\/Scratch-App .*-Remote origin -NoSync/i), 'the land script is the last step');
  assert.doesNotMatch(steps.join('\n'), /app-ask\.mjs (?:open-pr|ready|merge)/, 'no second question');
  assert.match(steps[at(/land-pr\.ps1/)], /-RepoPath '[^']+' -Remote/, 'a folder with a space still lands');
  const out = cli(['--repo', dir, '--name', 'Rev4nchist/Scratch-App']).stdout;
  for (const s of steps) assert.ok(out.includes(s), s);
  for (const wr of plan.writes) assert.ok(!wr.content.includes('ship-ask.mjs'), `${wr.path}: the steps are printed, never written into the app`);
});

test('FI-C2: the printed appRepos block passes the contract validator and names the jobs of the written workflows; CCv3 is not written', () => {
  const dir = scratchRepo();
  const ccv3Config = path.join(REPO_ROOT, 'review-router.config.json');
  const before = fs.readFileSync(ccv3Config, 'utf8');
  const plan = planInit({ root: dir, name: 'Rev4nchist/Scratch-App' });
  const step = plan.printOnly.find((p) => p.id === 'contract');
  assert.ok(step && step.dave === true, "the contract step is printed for Dave's tap");
  const block = JSON.parse(step.command.slice(step.command.indexOf('{')));
  assert.deepEqual(Object.keys(block.appRepos), ['rev4nchist/scratch-app']);
  const got = appContractOf(block, 'Rev4nchist/Scratch-App');
  assert.equal(got.problem, null);
  assert.equal(got.contract.remote, 'origin');
  const jobs = plan.writes.filter((w) => w.path.startsWith('.github/workflows/'))
    .flatMap((w) => [...w.content.split(/^jobs:\s*$/m)[1].matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gm)].map((m) => m[1]));
  assert.deepEqual([...got.contract.required_checks].sort(), jobs.sort());
  applyInit(plan, {});
  assert.equal(fs.readFileSync(ccv3Config, 'utf8'), before);
});

// Card factory-contract-job-names: the contract names the jobs the workflow files will really have, a kept file included.
// Ways it can fail: a kept file's jobs are not read; a job with `name:` is listed by its id; a step name is read as a job name;
// a job whose check name cannot be read is guessed; --force still reads the file it replaces.
const putWorkflow = (dir, file, lines) => {
  fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.github', 'workflows', file), `${lines.join('\r\n')}\r\n`);
};
const contractJobs = (plan) => {
  const step = plan.printOnly.find((p) => p.id === 'contract');
  return JSON.parse(step.command.slice(step.command.indexOf('{'))).appRepos['rev4nchist/k'].required_checks;
};

test('FI-C3: a kept ci.yml gives the contract its own jobs, and the written gitleaks.yml adds its job', () => {
  const dir = scratchRepo();
  putWorkflow(dir, 'ci.yml', ['name: ci', 'on: [pull_request]', 'jobs:', '  # comment', '  build:', '    runs-on: ubuntu-latest', '    steps:',
    '      - name: not a job name', '        run: node --test', '  lint:', '    name: "Lint and types"  # shown in GitHub', '    runs-on: ubuntu-latest', '    steps:', '      - run: echo x']);
  const plan = planInit({ root: dir, name: 'rev4nchist/k' });
  assert.deepEqual(contractJobs(plan), ['build', 'Lint and types', 'gitleaks']);
  assert.ok(plan.notes.some((l) => l.includes('ci.yml') && l.includes('Lint and types')), plan.notes.join('\n'));
  assert.deepEqual(contractJobs(planInit({ root: dir, name: 'rev4nchist/k', force: true })), ['checks', 'gitleaks'], '--force replaces the file');
});

test('FI-C4: a job whose check name cannot be read is left out and named in a note, never guessed', () => {
  const dir = scratchRepo();
  putWorkflow(dir, 'ci.yml', ['on: pull_request', 'jobs:', '  test:', '    strategy:', '      matrix:', '        node: [20, 22]', '    runs-on: ubuntu-latest',
    '  shared:', '    uses: ./.github/workflows/x.yml', '  titled:', '    name: build ${{ github.ref }}', '  plain:', '    runs-on: ubuntu-latest']);
  putWorkflow(dir, 'gitleaks.yml', ['on:', '  pull_request:', 'jobs:', '  scan: { runs-on: ubuntu-latest }']);
  const plan = planInit({ root: dir, name: 'rev4nchist/k' });
  assert.deepEqual(contractJobs(plan), ['plain']);
  for (const id of ['test', 'shared', 'titled', 'scan']) assert.ok(plan.notes.some((l) => l.includes('cannot be read') && l.includes(id)), `${id}: ${plan.notes.join('\n')}`);
});

test('FI-C5: no readable job gives an empty list, which the contract validator refuses, and a note says so', () => {
  const dir = scratchRepo();
  putWorkflow(dir, 'ci.yml', ['name: empty']);
  putWorkflow(dir, 'gitleaks.yml', ['name: empty']);
  const plan = planInit({ root: dir, name: 'rev4nchist/k' });
  assert.deepEqual(contractJobs(plan), []);
  assert.ok(plan.notes.some((l) => /no CI job/.test(l)), plan.notes.join('\n'));
});

const branchContexts = (plan) => {
  const step = plan.printOnly.find((p) => p.id === 'branch-rule');
  return JSON.parse(step.command.slice(step.command.indexOf('(body: ') + '(body: '.length, step.command.lastIndexOf(')'))).required_status_checks.contexts;
};

test('FI-C6: the printed branch rule requires the same jobs as the contract', () => {
  const dir = scratchRepo();
  putWorkflow(dir, 'ci.yml', ['on: [pull_request]', 'jobs:', '  build:', '    runs-on: ubuntu-latest']);
  const plan = planInit({ root: dir, name: 'rev4nchist/k' });
  assert.deepEqual(branchContexts(plan), ['build', 'gitleaks']);
  assert.deepEqual(branchContexts(plan), contractJobs(plan));
});

test('FI-C7: a kept workflow with no pull_request trigger is left out with a note; each trigger form counts', () => {
  const job = ['jobs:', '  build:', '    runs-on: ubuntu-latest'];
  const jobsWith = (on) => {
    const dir = scratchRepo();
    putWorkflow(dir, 'ci.yml', [...on, ...job]);
    return planInit({ root: dir, name: 'rev4nchist/k' });
  };
  for (const on of [['on: pull_request'], ['on: [push, pull_request]'], ['"on":', '  push:', '  pull_request:', '    branches: [main]'], ['on:', '- push', '- pull_request'], ['on: # why', '  - "pull_request"']]) {
    assert.deepEqual(contractJobs(jobsWith(on)), ['build', 'gitleaks'], on.join(' | '));
  }
  for (const on of [['on: push'], ['on:', '  push:', '    branches: [pull_request]'], ['on: [pull_request_target]'], ['name: no trigger']]) {
    const plan = jobsWith(on);
    assert.deepEqual(contractJobs(plan), ['gitleaks'], on.join(' | '));
    assert.ok(plan.notes.some((l) => l.includes('ci.yml') && l.includes('no pull_request trigger') && l.includes('build')), plan.notes.join('; '));
  }
});

test('FI7: a new app gets no review bot (Dave, typed 2026-12-27): no step and no written file asks for Greptile or CodeRabbit, and the printed contract says reviewers none', () => {
  const dir = scratchRepo();
  const out = cli(['--repo', dir, '--name', 'rev4nchist/scratch-app']).stdout;
  assert.doesNotMatch(out, /greptile|coderabbit/i);
  assert.match(out, /"reviewers":"none"/);
  const plan = planInit({ root: dir, name: 'rev4nchist/scratch-app' });
  for (const w of plan.writes) assert.doesNotMatch(w.content, /greptile|coderabbit/i, `${w.path} names a review bot`);
});

// ---- CLI run 1 findings of 5ca2c57f, one row each (seat ruling 19:50 CST) ----

test('FI8 (finding 1): the CI workflow installs the app dependencies before it runs a gate; a dependency-free app gets no install step', () => {
  const withLock = scratchRepo({ devDependencies: { vitest: '^2.0.0' } });
  fs.writeFileSync(path.join(withLock, 'package-lock.json'), '{}');
  const a = planInit({ root: withLock, name: 'rev4nchist/a' }).writes.find((w) => w.path === '.github/workflows/ci.yml').content;
  assert.match(a, /run: npm ci/);
  assert.ok(a.indexOf('npm ci') < a.indexOf('node --test'), 'the install comes before the gate');
  const noLock = scratchRepo({ dependencies: { left: '1.0.0' } });
  assert.match(planInit({ root: noLock, name: 'rev4nchist/b' }).writes.find((w) => w.path === '.github/workflows/ci.yml').content, /run: npm install/);
  const bare = scratchRepo();
  assert.doesNotMatch(planInit({ root: bare, name: 'rev4nchist/c' }).writes.find((w) => w.path === '.github/workflows/ci.yml').content, /npm (ci|install)/);
});

test('FI9 (finding 2): CI is built from the config that stays. A kept config with other gates gives CI those gates; a kept config with none is a conflict', () => {
  const dir = scratchRepo();
  const kept = { pre_pr: { summary_mode: 'fail', app_gates: [{ id: 'critical', cmd: 'node', args: ['--test', 'critical/'], timeoutMs: 60000 }] } };
  fs.writeFileSync(path.join(dir, 'review-router.config.json'), JSON.stringify(kept));
  const plan = planInit({ root: dir, name: 'rev4nchist/x', force: false });
  assert.equal(plan.refusal, null);
  const ci = plan.writes.find((w) => w.path === '.github/workflows/ci.yml').content;
  assert.match(ci, /node --test critical\//);
  assert.doesNotMatch(ci, /run: node --test\s*$/m, 'CI must not run the package.json gate');
  const bad = scratchRepo();
  fs.writeFileSync(path.join(bad, 'review-router.config.json'), JSON.stringify({ pre_pr: { summary_mode: 'fail' } }));
  const r = cli(['--repo', bad, '--apply']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /app_gates/);
  assert.equal(fs.existsSync(path.join(bad, '.github')), false, 'a conflict writes nothing');
  assert.equal(cli(['--repo', bad, '--apply', '--force']).status, 0);
});

test('FI10 (finding 3): the printed branch-rule body requires a pull request with zero approvals, and the printed text carries that exact body', () => {
  assert.equal(typeof FI.branchRuleBody, 'function', 'branchRuleBody is exported');
  const expected = {
    required_status_checks: { strict: true, contexts: ['checks', 'gitleaks'] },
    enforce_admins: false,
    required_pull_request_reviews: { required_approving_review_count: 0 },
    restrictions: null,
    allow_force_pushes: false,
    allow_deletions: false,
  };
  assert.deepEqual(FI.branchRuleBody(), expected);
  const out = cli(['--repo', scratchRepo(), '--name', 'rev4nchist/y']).stdout;
  assert.ok(out.includes(JSON.stringify(expected)), 'the dry run prints the exact body');
});

test('FI11 (finding 4): a failed git config is a failure: hasFailure is true and the CLI exit code is 1; the file writes stay', () => {
  assert.equal(typeof FI.hasFailure, 'function', 'hasFailure is exported');
  const dir = scratchRepo();
  const plan = planInit({ root: dir, name: 'rev4nchist/z' });
  const failing = () => ({ status: 1, stdout: '', stderr: 'boom' });
  const results = applyInit(plan, { git: failing });
  assert.equal(FI.hasFailure(results), true);
  assert.ok(fs.existsSync(path.join(dir, 'review-router.config.json')), 'the written files stay for a retry');
  assert.equal(FI.hasFailure(applyInit(planInit({ root: scratchRepo(), name: 'rev4nchist/ok' }), { git: () => ({ status: 0, stdout: '1+ok@users.noreply.github.com', stderr: '' }) })), false);
  assert.equal(FI.exitCodeFor(results), 1);
});

test('FI12 (finding 5): a --gate argument with a shell character is refused, fail closed, and the character is named', () => {
  for (const [bad, named] of [['node --test --test-name-pattern=a|b', '|'], ['node --test a&b', '&'], ['node --test a;b', ';'], ['node --test <x', '<'], ['node --test >x', '>'], ['node --test `x`', '`'], ['node --test $HOME', '$']]) {
    const r = cli(['--repo', scratchRepo(), '--apply', '--gate', bad]);
    assert.equal(r.status, 1, `${bad}: ${r.stdout}${r.stderr}`);
    assert.ok((r.stdout + r.stderr).includes(`'${named}'`), `${bad}: the refused character ${named} is named`);
  }
  const plan = planInit({ root: scratchRepo(), gates: ['node --test\nrm -rf x'] });
  assert.match(plan.refusal ?? '', /newline/);
  assert.equal(cli(['--repo', scratchRepo(), '--gate', 'node --test --test-name-pattern=ok']).status, 0);
});

// ---- Card checks-fail-closed: a kept config goes into the CI file, so it takes the same refusal as --gate ----

const keptGate = (gate) => {
  const dir = scratchRepo();
  fs.writeFileSync(path.join(dir, 'review-router.config.json'), JSON.stringify({ pre_pr: { summary_mode: 'fail', app_gates: [{ id: 'critical', cmd: 'node', args: ['--test'], timeoutMs: 60000, ...gate }] } }));
  return dir;
};

test('FI24: a kept gate with a shell character in an argument is refused and no CI file is written', () => {
  const dir = keptGate({ args: ['--test', 'a;b'] });
  const r = cli(['--repo', dir, '--apply']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok((r.stdout + r.stderr).includes("';'"), 'the refused character is named');
  assert.equal(fs.existsSync(path.join(dir, '.github')), false, 'nothing is written');
});

test('FI25: a kept gate with a newline in its id is refused, and so are args that are not a list of texts', () => {
  for (const gate of [{ id: 'x\n        run: echo pwn' }, { args: 'a b' }, { args: [1] }]) {
    const plan = planInit({ root: keptGate(gate), name: 'rev4nchist/x' });
    assert.notEqual(plan.refusal, null, JSON.stringify(gate));
    assert.deepEqual(plan.writes, []);
  }
});

test('FI26: a kept gate that CI would read as other words than pre-pr is refused', () => {
  const odd = [{ args: ['--test', '#', 'x.test.js'] }, { cmd: 'NODE_OPTIONS=--require=./x.cjs' }, { args: ['-e', 'process.exit(1) '] },
    { args: ["'a'"] }, { args: ['*.test.js'] }, { args: ['--test\u2028    permissions: write-all'] }, { id: { x: 1 } }];
  for (const gate of odd) assert.notEqual(planInit({ root: keptGate(gate), name: 'rev4nchist/x' }).refusal, null, JSON.stringify(gate));
  const plain = planInit({ root: keptGate({ id: 'type-check', args: ['--test', '--test-reporter=tap', 'critical/a_b.test.mjs'] }), name: 'rev4nchist/x' });
  assert.equal(plain.refusal, null);
});

test('FI27: a gate whose command only a shell has is refused: CI would pass it and pre-pr cannot start it', () => {
  for (const bad of ['exit 0', '. ./check.sh', 'source check.sh', 'cd app', 'eval true', ': ok', 'declare npm test', 'hash', 'time npm test', 'X=1', '\\exit 0', '"exit" 0']) {
    const plan = planInit({ root: scratchRepo(), gates: ['node --test', bad] });
    assert.match(plan.refusal ?? '', /shell/, bad);
    assert.deepEqual(plan.writes, []);
    const [cmd, ...args] = bad.split(' ');
    assert.match(planInit({ root: keptGate({ cmd, args }), name: 'rev4nchist/x' }).refusal ?? '', /shell/, `kept: ${bad}`);
  }
  assert.equal(planInit({ root: scratchRepo(), gates: ['node --test source .'] }).refusal, null, 'the same words as arguments pass');
});

test('FI28: a --gate text or test script that CI reads as other words than pre-pr does not reach the CI file as written', () => {
  for (const bad of ['node -e "process.exit(1)"', 'node --test test/*.test.mjs', 'node x.js # note']) {
    const plan = planInit({ root: scratchRepo(), gates: [bad] });
    assert.match(plan.refusal ?? '', /plain words/, bad);
    assert.deepEqual(plan.writes, []);
    const fromScript = planInit({ root: scratchRepo({ scripts: { test: bad } }), name: 'rev4nchist/x' });
    assert.equal(fromScript.refusal, null, bad);
    assert.deepEqual(fromScript.gates.map((g) => [g.cmd, ...g.args]), [['npm', 'test']], bad);
  }
});

// ---- Card factory-init-pnpm ----
// Ways it can fail: a pnpm app gets the npm install; the runner has no pnpm; the version floats; a version text reaches the `run:` line unchecked;
// an npm app with a stray pnpm lockfile changes; a damaged field gives npm in silence; a pnpm gate gets a runner with no pnpm.
const ciOf = (plan) => plan.writes.find((w) => w.path === '.github/workflows/ci.yml').content;
const runLines = (ci) => [...ci.matchAll(/^ {8}run: (.+)$/gm)].map((m) => m[1]);
/** Every changed or new file, .gitignore and .githooks too (snapshot skips each name that starts with .git). */
const treeOf = (dir) => git(dir, 'status', '--porcelain', '-uall');
/** A scratch app with one dependency and the named (empty) lock files. */
function appWith(locks, extra = {}) {
  const dir = scratchRepo({ devDependencies: { typescript: '5.9.3' }, ...extra });
  for (const f of locks) fs.writeFileSync(path.join(dir, f), f.endsWith('.json') ? '{}' : 'lockfileVersion: "9.0"\n');
  return dir;
}

test('FI13: a pnpm app gets pnpm on the runner in the exact version of package.json, then a frozen install, then the gate', () => {
  for (const field of ['pnpm@10.22.0', 'pnpm@10.22.0+sha512.0a1b2c']) {
    const plan = planInit({ root: appWith(['pnpm-lock.yaml'], { packageManager: field }), name: 'rev4nchist/p' });
    assert.equal(plan.refusal, null);
    assert.deepEqual(runLines(ciOf(plan)), ['npm install -g pnpm@10.22.0', 'pnpm install --frozen-lockfile', 'node --test'], field);
  }
  const noLock = planInit({ root: appWith([], { packageManager: 'pnpm@10.22.0' }), name: 'rev4nchist/p' });
  assert.deepEqual(runLines(ciOf(noLock)), ['npm install -g pnpm@10.22.0', 'pnpm install', 'node --test'], 'a frozen install needs a lock file');
  const npmLock = planInit({ root: appWith(['package-lock.json'], { packageManager: 'pnpm@10.22.0' }), name: 'rev4nchist/p' });
  assert.deepEqual(runLines(ciOf(npmLock)), ['npm install -g pnpm@10.22.0', 'pnpm install', 'node --test'], 'the field wins over the lock file of npm');
});

test('FI14: a pnpm app with no exact version in packageManager is refused with exit 1, and nothing is written', () => {
  const cases = [{}, { packageManager: '' }, { packageManager: ' pnpm@10.22.0' }, { packageManager: 'pnpm' }, { packageManager: 'pnpm@latest' }, { packageManager: 'pnpm@^10.0.0' }, { packageManager: 'pnpm@10' }, { packageManager: 'pnpm@10.22.0 && echo x' }, { packageManager: 'pnpm@10.22.0\necho x' }];
  for (const extra of cases) {
    const dir = appWith(['pnpm-lock.yaml'], extra);
    const before = treeOf(dir);
    const r = cli(['--repo', dir, '--apply']);
    assert.equal(r.status, 1, `${JSON.stringify(extra)}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /packageManager/, 'the refusal names the field to set');
    assert.equal(treeOf(dir), before, 'a refusal writes nothing');
  }
});

test('FI15: package-lock.json with no pnpm field stays an npm app, also beside a pnpm lock file', () => {
  for (const locks of [['package-lock.json'], ['package-lock.json', 'pnpm-lock.yaml']]) {
    assert.deepEqual(runLines(ciOf(planInit({ root: appWith(locks), name: 'rev4nchist/n' }))), ['npm ci', 'node --test'], locks.join(' + '));
  }
});

test('FI16: the CI file of an npm app keeps its text byte for byte (the pinned checkout line aside)', () => {
  const before = [
    '# .github/workflows/ci.yml. The job name "checks" is the status check of the branch rule.', 'name: ci', 'on:', '  pull_request:', '    branches: [main]',
    '  push:', '    branches: [main]', 'permissions:', '  contents: read', 'jobs:', '  checks:', '    runs-on: ubuntu-latest', '    steps:', '      - uses: PINNED',
    '        with:', '          persist-credentials: false', '      - name: install', '        run: npm ci', '      - name: tests', '        run: npm test', ''].join('\n');
  const dir = appWith(['package-lock.json'], { scripts: { test: 'vitest run' } });
  assert.equal(ciOf(planInit({ root: dir, name: 'rev4nchist/n' })).replace(/uses: actions\/checkout@.+/, 'uses: PINNED'), before);
});

test('FI17: a pnpm app gets the default gate `npm test`; a gate typed as pnpm stays, with a note that the local check cannot start it on Windows', () => {
  const dir = appWith(['pnpm-lock.yaml'], { packageManager: 'pnpm@10.22.0', scripts: { test: 'vitest run' } });
  const byDefault = planInit({ root: dir, name: 'rev4nchist/p' });
  assert.deepEqual(byDefault.gates.map((g) => [g.cmd, g.args]), [['npm', ['test']]]);
  assert.ok(!byDefault.notes.some((l) => l.includes('Windows')), byDefault.notes.join('\n'));
  const typed = planInit({ root: dir, name: 'rev4nchist/p', gates: ['pnpm test'] });
  assert.deepEqual(typed.gates.map((g) => [g.cmd, g.args]), [['pnpm', ['test']]]);
  assert.ok(typed.notes.some((l) => l.includes('pnpm test') && l.includes('Windows') && l.includes('npm test')), typed.notes.join('\n'));
});

test('FI18: a pnpm gate in an app that names no pnpm version is refused, typed or from a config that stays: the runner would have no pnpm', () => {
  const typed = appWith(['package-lock.json']);
  const before = treeOf(typed);
  const r = cli(['--repo', typed, '--gate', 'pnpm test', '--apply']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /packageManager/);
  assert.equal(treeOf(typed), before, 'a refusal writes nothing');
  const kept = appWith(['package-lock.json']);
  fs.writeFileSync(path.join(kept, 'review-router.config.json'), JSON.stringify({ pre_pr: { app_gates: [{ id: 'tests', cmd: 'pnpm', args: ['test'] }] } }));
  assert.match(planInit({ root: kept, name: 'rev4nchist/k' }).refusal ?? '', /packageManager/);
});

/** Text that must never reach a new project's files: it is CCv3 workflow text, not the app's. */
const CCV3_TEXT = [
  [/dave/i, 'a personal name'],
  [/ccv3|continuous-claude/i, 'the harness name'],
  [/scripts[\\/]/i, 'a CCv3 script path'],
  [/factory-init|factory-repo/i, 'a CCv3 card or tool name'],
  [/\bcards?\b/i, 'a card id'],
  [/\blanes?\b/i, 'a lane id'],
  [/C:[\\/]Users/i, 'a local user path'],
];

function writtenFiles(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath ?? e.path, e.name))
    .filter((f) => !f.split(path.sep).includes('.git'));
}

test('FI-N1: every file --apply writes holds neutral text: no CCv3 path, card id, lane id, tool name or personal name', () => {
  const dir = scratchRepo();
  const r = cli(['--repo', dir, '--name', 'owner/scratch-app', '--apply']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const files = writtenFiles(dir).filter((f) => FILES.some((w) => f.replace(/\\/g, '/').endsWith(w)));
  assert.ok(files.length >= FILES.length, `the scan must read the written files (read ${files.length})`);
  const hits = [];
  for (const f of files) {
    fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
      for (const [re, what] of CCV3_TEXT) if (re.test(line)) hits.push(`${path.relative(dir, f)}:${i + 1} ${what}: ${line.trim().slice(0, 90)}`);
    });
  }
  assert.deepEqual(hits, [], `CCv3 text in a new project:\n${hits.join('\n')}`);
});

// ---- No step by hand after the init: the exclude lines of this machine and the git address of the folder ----
// Ways it can fail: the preflight counts a harness file as uncommitted; a second run doubles a line; own lines of the file are lost; a linked worktree gets
// its own file that git never reads; a line hides new files of an app that tracks that path; an address is printed; a noreply address of the folder is replaced.
const HARNESS_FILES = ['CLAUDE.local.md', '.claude/settings.local.json', '.tldr/cache/graph.json', '.tldrignore', 'thoughts/shared/note.md'];
const putHarnessFiles = (dir) => HARNESS_FILES.forEach((f) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), 'x\n'); });
const cleanRow = (dir) => checkGit(makeGit(dir), 'main').find((r) => r.step === 'git:clean');
const commitAll = (dir) => { git(dir, 'add', '-A'); git(dir, '-c', `core.hooksPath=${path.join(tmp, 'no-hooks')}`, 'commit', '-q', '-m', 'work'); };
const excludeFile = (dir) => path.resolve(dir, git(dir, 'rev-parse', '--git-path', 'info/exclude'));
const readOr = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const excludeLines = (dir) => (readOr(excludeFile(dir)) ?? '').split(/\r?\n/);
const NOREPLY = /^[^@\s]+@users\.noreply\.github\.com$/;
const localAddress = (dir) => spawnSync('git', ['config', '--local', 'user.email'], { cwd: dir, encoding: 'utf8', windowsHide: true }).stdout.trim();

test('FI-H1: the harness files of a fresh app folder fail git:clean of the preflight before the init, and pass it after', () => {
  const dir = scratchRepo();
  putHarnessFiles(dir);
  assert.equal(cleanRow(dir).status, 'FAIL', 'the control: without the init the check fails');
  for (const f of new Set(HARNESS_FILES.map((h) => h.split('/')[0]))) fs.rmSync(path.join(dir, f), { recursive: true });
  assert.equal(cli(['--repo', dir, '--name', 'rev4nchist/h', '--apply']).status, 0);
  commitAll(dir);
  putHarnessFiles(dir);
  assert.equal(cleanRow(dir).status, 'PASS', cleanRow(dir).detail);
  fs.writeFileSync(path.join(dir, 'new.js'), '');
  assert.match(cleanRow(dir).detail, /^1 uncommitted path\(s\): new\.js$/, 'a file of the app still counts');
});

test('FI-H2: a second run doubles no line, and own lines of the exclude file stay, also with CRLF or no newline at the end', () => {
  for (const own of ['# mine\nsecret-notes/', '# mine\r\nsecret-notes/\r\n/.tldr/\r\n']) {
    const dir = scratchRepo();
    fs.mkdirSync(path.dirname(excludeFile(dir)), { recursive: true });
    fs.writeFileSync(excludeFile(dir), own);
    assert.equal(cli(['--repo', dir, '--apply']).status, 0);
    const once = readOr(excludeFile(dir));
    assert.ok(once.startsWith(own), 'the own text stays as it was');
    for (const l of ['secret-notes/', '/CLAUDE.local.md', '/.claude/', '/.tldr/', '/.tldrignore', '/thoughts/']) assert.equal(excludeLines(dir).filter((x) => x === l).length, 1, l);
    assert.match(cli(['--repo', dir, '--apply']).stdout, /info\/exclude.*unchanged/);
    assert.equal(readOr(excludeFile(dir)), once);
  }
});

test('FI-H3: a linked worktree gets the lines in the file that git reads, and a missing info folder is made', () => {
  const dir = scratchRepo();
  fs.rmSync(path.join(dir, '.git', 'info'), { recursive: true, force: true });
  const linked = path.join(tmp, `linked${n += 1}`);
  git(dir, 'worktree', 'add', '-q', '-b', 'side', linked);
  assert.equal(cli(['--repo', linked, '--apply']).status, 0);
  commitAll(linked);
  putHarnessFiles(linked);
  assert.equal(cleanRow(linked).status, 'PASS', cleanRow(linked).detail);
  assert.match(readOr(path.join(dir, '.git', 'info', 'exclude')) ?? '', /^\/\.tldrignore$/m);
});

test('FI-H4: no line for a path that the app tracks: a new file there stays visible, and a note names the path', () => {
  const dir = scratchRepo();
  fs.mkdirSync(path.join(dir, 'thoughts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'thoughts', 'plan.md'), 'x\n');
  commitAll(dir);
  const r = cli(['--repo', dir, '--apply']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(excludeLines(dir).includes('/.claude/') && !excludeLines(dir).includes('/thoughts/'), excludeLines(dir).join(' | '));
  assert.match(r.stdout, /NOTE: .*thoughts\//);
  commitAll(dir);
  fs.writeFileSync(path.join(dir, 'thoughts', 'next.md'), 'x\n');
  assert.match(cleanRow(dir).detail, /thoughts\/next\.md/);
});

test('FI-H9: an app that tracks .claude/skills: a harness folder beside it fails git:clean, the note names the file to edit, and one line there passes it', () => {
  const dir = scratchRepo();
  const put = (f) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), 'x\n'); };
  put('.claude/skills/one/SKILL.md');
  commitAll(dir);
  const out = cli(['--repo', dir, '--apply']).stdout;
  commitAll(dir);
  put('.claude/cache/a.json');
  put('.claude/tmp/graph.json');
  assert.match(cleanRow(dir).detail, /^1 uncommitted path\(s\): \.claude\/tmp\/graph\.json$/, 'the cache folder is in .gitignore, the other one is not');
  const note = out.split('\n').find((l) => l.startsWith('NOTE: ') && l.includes('.claude/')) ?? '';
  assert.match(note, /git:clean/);
  const named = /add the folder of that file to (.+)$/.exec(note)?.[1] ?? '';
  assert.equal(fs.realpathSync.native(path.resolve(named)), fs.realpathSync.native(excludeFile(dir)), note);
  fs.appendFileSync(named, '.claude/tmp/\n');
  assert.equal(cleanRow(dir).status, 'PASS', cleanRow(dir).detail);
  put('.claude/skills/two/SKILL.md');
  assert.match(cleanRow(dir).detail, /skills\/two\/SKILL\.md/, 'a new skill of the app stays visible');
});

test('FI-H10: the lines bind to the top of the repo: a new file in docs/thoughts/ or packages/x/.claude/ of the app stays visible', () => {
  const dir = scratchRepo();
  const put = (f) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), 'x\n'); };
  put('docs/thoughts/first.md');
  put('packages/x/.claude/first.md');
  assert.equal(cli(['--repo', dir, '--apply']).status, 0);
  commitAll(dir);
  put('docs/thoughts/next.md');
  put('packages/x/.claude/next.md');
  assert.match(cleanRow(dir).detail, /^2 uncommitted path\(s\): docs\/thoughts\/next\.md, packages\/x\/\.claude\/next\.md$/);
});

test('FI-H13: older lines with no slash in front stay and do the work: the run adds only what is missing, says "unchanged" when nothing is, and names them', () => {
  const old = ['CLAUDE.local.md', '.claude/', '.tldr/', '.tldrignore', 'thoughts/'];
  for (const [have, added] of [[old, []], [old.slice(0, 4), ['/thoughts/']]]) {
    const dir = scratchRepo();
    fs.mkdirSync(path.dirname(excludeFile(dir)), { recursive: true });
    fs.writeFileSync(excludeFile(dir), `${have.join('\n')}\n`);
    const dry = cli(['--repo', dir]).stdout;
    assert.match(dry, added.length === 0 ? /info\/exclude.*: unchanged/ : /info\/exclude.*would add/);
    const r = cli(['--repo', dir, '--apply']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, added.length === 0 ? /info\/exclude.*: unchanged/ : /info\/exclude.*lines added/);
    assert.deepEqual(excludeLines(dir), [...have, ...added, '']);
    assert.ok(r.stdout.includes(`NOTE: older lines with no slash in front stay as they are (${have.join(', ')})`), r.stdout);
    commitAll(dir);
    putHarnessFiles(dir);
    assert.equal(cleanRow(dir).status, 'PASS', cleanRow(dir).detail);
  }
});

test('FI-H11: when the app tracks a path after the init, the next run names the old line and the file, takes nothing out, and does not say that git shows new files', () => {
  const dir = scratchRepo();
  assert.equal(cli(['--repo', dir, '--apply']).status, 0);
  fs.mkdirSync(path.join(dir, 'thoughts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'thoughts', 'plan.md'), 'x\n');
  git(dir, 'add', '-f', 'thoughts/plan.md');
  const before = readOr(excludeFile(dir));
  const note = cli(['--repo', dir, '--apply']).stdout.split('\n').find((l) => l.startsWith('NOTE: the app tracks')) ?? '';
  assert.match(note, /\/thoughts\/.*still hides.*Take it out by hand of .*info\/exclude$/);
  assert.doesNotMatch(note, /git shows each new file/);
  assert.equal(readOr(excludeFile(dir)), before);
});

test('FI-H12: an address of the worktree level wins over the folder: the run says so and fails, it does not say "set"', () => {
  const dir = scratchRepo();
  git(dir, 'config', 'extensions.worktreeConfig', 'true');
  git(dir, 'config', '--worktree', 'user.email', 'level@example.invalid');
  const r = cli(['--repo', dir, '--apply']);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /user\.email.*failed: .*another config level/);
  assert.ok(!(r.stdout + r.stderr).includes('level@example.invalid'), 'an address was printed');
});

test('FI-H5: a dry run says what it would do and changes neither the exclude file nor the address', () => {
  const dir = scratchRepo();
  const before = [readOr(excludeFile(dir)), localAddress(dir)];
  const out = cli(['--repo', dir]).stdout;
  assert.match(out, /info\/exclude.*would add/);
  assert.match(out, /user\.email.*would set/);
  assert.deepEqual([readOr(excludeFile(dir)), localAddress(dir)], before);
});

test('FI-H14: a dry run asks the same account list as the apply: with no noreply address there it says "would fail", not "would set"', () => {
  const plan = planInit({ root: scratchRepo(), name: 'other/app' });
  const lineFor = (email) => FI.render(plan, null, false, { authByOwner: { _default: 'a' }, accounts: email ? { a: { email } } : {} }).split('\n').find((l) => l.includes('user.email'));
  assert.match(lineFor('8+a@users.noreply.github.com'), /would set/);
  for (const email of ['a@example.invalid', null]) {
    assert.match(lineFor(email), /would fail: .*no noreply address/);
    assert.doesNotMatch(lineFor(email), /would set|@/);
  }
});

test('FI-H6: a folder with no noreply address gets the one of its account, in this folder only, and no output holds an address', () => {
  const dir = scratchRepo();
  const list = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'github', 'accounts.json'), 'utf8'));
  const account = list.accounts[list.authByOwner._default];
  const base = ['--repo', dir, '--name', 'rev4nchist/h'];
  const dry = [cli(base), cli([...base, '--json'])];
  assert.equal(localAddress(dir), 'scratch@example.invalid', 'the control: a dry run sets nothing');
  const wet = [cli([...base, '--apply', '--json']), cli([...base, '--apply'])];
  assert.match(localAddress(dir), NOREPLY);
  assert.ok([account.email, ...account.emailAliases].includes(localAddress(dir)), 'the address is one of the account');
  for (const r of [...dry, ...wet]) {
    assert.equal(r.status, 0, r.stderr);
    for (const a of ['scratch@example.invalid', account.email, localAddress(dir)]) assert.ok(!(r.stdout + r.stderr).includes(a), 'an address was printed');
  }
});

test('FI-H7: a noreply address that the folder has already stays, from its own config or from the config of the user', () => {
  const mine = '7+someone-else@users.noreply.github.com';
  const own = scratchRepo();
  git(own, 'config', '--local', 'user.email', mine);
  assert.match(cli(['--repo', own, '--apply']).stdout, /user\.email.*unchanged/);
  assert.equal(localAddress(own), mine);
  const byUser = scratchRepo();
  git(byUser, 'config', '--local', '--unset', 'user.email');
  const userConfig = path.join(tmp, 'user.gitconfig');
  fs.writeFileSync(userConfig, `[user]\n\temail = ${mine}\n`);
  assert.match(cli(['--repo', byUser, '--apply'], { env: { ...process.env, GIT_CONFIG_GLOBAL: userConfig } }).stdout, /user\.email.*unchanged/);
  assert.equal(localAddress(byUser), '', 'nothing to set');
});

test('FI-H8: the account of the owner gives the address; an account with no noreply address is a failure, and the folder keeps what it had', () => {
  const accounts = { authByOwner: { _default: 'a', 'Some-Org': 'b' },
    accounts: { a: { email: 'a@example.invalid', emailAliases: [] }, b: { email: 'b@example.invalid', emailAliases: ['8+b@users.noreply.github.com'] } } };
  const org = scratchRepo();
  assert.equal(FI.hasFailure(applyInit(planInit({ root: org, name: 'some-org/app' }), { accounts })), false);
  assert.equal(localAddress(org), '8+b@users.noreply.github.com');
  for (const list of [accounts, {}]) {
    const dir = scratchRepo();
    const results = applyInit(planInit({ root: dir, name: 'other/app' }), { accounts: list });
    assert.equal(FI.exitCodeFor(results), 1);
    assert.equal(localAddress(dir), 'scratch@example.invalid');
    assert.doesNotMatch(JSON.stringify(results), /@/);
  }
});
