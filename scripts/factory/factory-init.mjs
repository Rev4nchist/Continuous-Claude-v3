#!/usr/bin/env node
// factory-init.mjs (card factory-repo-config, part B): one init step that sets a new app repo's own config.
//
// What it writes into the target repo (only with --apply; the default is a dry run that writes nothing):
//   review-router.config.json   the app's review config: path classes, review band, and pre_pr.app_gates (what pre-pr runs in app mode)
//   .githooks/pre-commit        the secret-scan commit hook (gitleaks on the staged files), and `git config core.hooksPath .githooks`
//   .github/workflows/ci.yml    one job that runs the app gates on a pull request and a push to main
//   .github/workflows/gitleaks.yml   the full-history secret scan (the CCv3 workflow, copied)
//   .gitignore                  the cache folders of the harness
// What it sets for this machine only (no file of the app holds it):
//   .git/info/exclude           the files and folders that the harness writes and the app does not track, so git:clean of the preflight passes
//   user.email of the folder    the noreply address of the account (scripts/github/accounts.json), when the folder has none of that form. It is never printed.
// What it never runs: a GitHub write (the branch rule), `lane.mjs project register`, the land script. It prints each
// of them with the words "needs Dave's tap". It sets no review bot, no Greptile and no CodeRabbit, and asks nobody to install one (Dave, typed 2026-12-27).
// An existing file that differs is kept, unless --force. The CCv3 repo, a folder that is not a git repo and the home folder are refused.
//
// Usage: node scripts/factory/factory-init.mjs --repo <folder> [--name owner/name] [--gate "cmd arg ..."]... [--apply] [--force] [--json]
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_ROOT = path.resolve(HERE, '..', '..');

/** The files the step writes, in the order the plan lists them. */
export const FILES = ['review-router.config.json', '.githooks/pre-commit', '.github/workflows/ci.yml', '.github/workflows/gitleaks.yml', '.gitignore'];
export const IGNORE_LINES = ['.claude/cache/', '.claudedocs/'];
/**
 * What the harness and its sessions write into an app folder. The lines go into the exclude file of git, which stays on this machine.
 * The slash in front binds a line to the top of the repo: a folder docs/thoughts/ belongs to the app.
 */
export const EXCLUDE_LINES = ['/CLAUDE.local.md', '/.claude/', '/.tldr/', '/.tldrignore', '/thoughts/'];
const NOREPLY = /^[^@\s]+@users\.noreply\.github\.com$/i;
const CHECKOUT = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1';

const realGit = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
const norm = (p) => path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const realOr = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };

/** The real git common dir of a folder, or null when it is no git repo. */
function commonDir(dir, git) {
  const r = git(dir, 'rev-parse', '--git-common-dir');
  if (!r || r.status !== 0 || !String(r.stdout).trim()) return null;
  return realOr(path.resolve(dir, String(r.stdout).trim()));
}

/** Why `root` may not be set up, or null. */
export function refusalFor(root, git = realGit) {
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) return `refusing ${root}: not a folder`;
  if (norm(realOr(root)) === norm(realOr(os.homedir()))) return `refusing ${root}: it is the home folder`;
  const theirs = commonDir(root, git);
  if (theirs === null) return `refusing ${root}: not a git repo (run git init first)`;
  const mine = commonDir(SCRIPT_ROOT, git);
  if (mine !== null && norm(mine) === norm(theirs)) return `refusing ${root}: this is the CCv3 repo; its config is not made by this step`;
  return null;
}

const SHELL_CHARS = ['|', '&', ';', '<', '>', '`', '$'];

/** Why a --gate text is refused, or null. A shell character would turn one argument into a shell command in the generated CI (fail closed). */
export function gateRefusal(text) {
  const s = String(text);
  if (/[\r\n]/.test(s)) return 'refusing --gate: a newline in a gate text';
  const bad = SHELL_CHARS.find((c) => s.includes(c));
  return bad ? `refusing --gate "${s}": the shell character '${bad}' is not allowed (no shell runs a gate, so put arguments in plain words)` : null;
}

/** Every bash builtin with no program of the same name, and `time` and `coproc`: CI would run them, pre-pr (no shell) cannot. */
const SHELL_WORDS = new Set(('. : alias bg bind break builtin caller cd command compgen complete compopt continue coproc declare dirs disown enable eval exec exit export '
  + 'fc fg getopts hash help history jobs let local logout mapfile popd pushd read readarray readonly return set shift shopt source suspend time times trap type '
  + 'typeset ulimit umask unalias unset wait').split(' '));

/** A program name as a shell reads it unchanged: no quote, backslash or `=`, which would hide a shell word or assign a variable. */
const PROGRAM = /^[A-Za-z0-9_@+.:/-]+$/;

/** Why the command of a gate is refused, or null. */
const shellWordRefusal = (cmd) => (PROGRAM.test(cmd) && !SHELL_WORDS.has(cmd) ? null
  : `refusing the gate command '${cmd}': a shell would not run it as a program, so CI could pass with no test run and pre-pr cannot start it. Use a program name`);

/** A word that the shell, YAML and pre-pr (no shell) all read the same way. */
const PLAIN_WORD = /^[A-Za-z0-9_@%+,./:=-]+$/;

/** Why the words of a --gate text are refused, or null: the config written from them must pass keptGateRefusal on the next run. */
const plainRefusal = (text) => (String(text).trim().split(/\s+/).every((w) => PLAIN_WORD.test(w)) ? null
  : `refusing --gate "${text}": CI would not read it as pre-pr does. Use plain words`);

/** Why a gate of a config that stays is refused, or null. Its id, command and arguments go into the CI file as written. */
function keptGateRefusal(gate) {
  const args = gate.args ?? [];
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) return 'refusing the existing review-router.config.json: the args of a gate are not a list of texts. Nothing was written.';
  const bad = [gate.id, gate.cmd, ...args].map(gateRefusal).find((r) => r !== null);
  if (bad) return `${bad.replace('refusing --gate', 'refusing a gate of the existing review-router.config.json')}. Nothing was written.`;
  const shellWord = shellWordRefusal(gate.cmd);
  if (shellWord) return `${shellWord}. The gate is in the existing review-router.config.json. Nothing was written.`;
  const plain = (w) => typeof w === 'string' && PLAIN_WORD.test(w);
  if (/^[\w-]+$/.test(typeof gate.id === 'string' ? gate.id : '') && plain(gate.cmd) && !gate.cmd.includes('=') && args.every(plain)) return null;
  return `refusing a gate of the existing review-router.config.json: CI would not read ${JSON.stringify([gate.id, gate.cmd, ...args])} as pre-pr does. Use plain words. Nothing was written.`;
}

/** "node --test" -> { id, cmd, args }. The command is one program, as pre-pr app mode wants (no shell runs it). */
function gateFromText(text, i) {
  const [cmd, ...args] = String(text).trim().split(/\s+/);
  return { id: i === 0 ? 'tests' : `gate-${i + 1}`, cmd, args, timeoutMs: 600000 };
}

/** The gates of the app: --gate texts, else the test script of package.json. No test script gives no gate (pre-pr then fails loud, which is right). */
export function detectGates(root, given = []) {
  if (given.length > 0) return given.map(gateFromText);
  let pkg = null;
  try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { /* no package.json */ }
  const test = pkg?.scripts?.test;
  if (typeof test !== 'string' || !test.trim()) return [];
  // A script with other than plain words (a quote, a glob) goes through npm, which reads it the same way everywhere.
  if (/^node\s/.test(test) && test.trim().split(/\s+/).every((w) => PLAIN_WORD.test(w))) return [gateFromText(test, 0)];
  return [{ id: 'tests', cmd: 'npm', args: ['test'], timeoutMs: 600000 }];
}

/** The app's review config, built on the shape of the CCv3 config so review-router.bandOf and pre-pr app mode read it. No CodeRabbit key. */
export function buildAppConfig(gates, ccv3Config) {
  const m = ccv3Config.matrix;
  const plane = ['.github/**', '.githooks/**', 'review-router.config.json'];
  return {
    _doc: [
      'Review and gate config of this repo. The review tooling reads it.',
      'classes: path globs per risk class. r3 (data and migrations) is CRITICAL. infra and steering raise the class. A path in no class is normal.',
      'matrix: the review band. control_plane lists the gate files of this repo; a change there scores. security_tier is HIGH at least.',
      'pre_pr.app_gates: what pre-pr runs in this repo (id, cmd, args, timeoutMs). A run with no gate fails. summary_mode fail: a missing summary file fails.',
      'Reviewer rule: no review bot, so nothing reviews a pull request by itself. Before the land, run pre-pr and ask the reviewers that the owner names. The owner edits this file.',
    ],
    deep_enabled: false,
    classes: {
      r3: ['**/*.sql', '**/drizzle/**', '**/migrations/**', '**/prisma/migrations/**', '**/supabase/migrations/**', '**/*.prisma'],
      infra: ['.github/**', '.githooks/**', '**/Dockerfile*', 'review-router.config.json'],
      steering: ['CLAUDE.md', 'AGENTS.md', '.claude/**'],
      docs: ['docs/**', '**/*.md'],
    },
    budget: ccv3Config.budget,
    checkpoint: { critical: plane, parser: [] },
    matrix: {
      control_plane: plane,
      security_tier: ['.githooks/**', 'review-router.config.json'],
      config_files: ['review-router.config.json', '.github/**', '.githooks/**'],
      test_markers: m.test_markers,
      logic_ext: m.logic_ext,
      gate_score: m.gate_score,
      weights: m.weights,
      bands: m.bands,
      bot_budget: m.bot_budget,
      slot: m.slot,
    },
    pre_pr: { summary_mode: 'fail', app_gates: gates },
  };
}

const HOOK = `#!/bin/sh
# gitleaks pre-commit: scans the staged changes only.
# A commit is blocked when gitleaks is missing or finds a possible secret. Do not bypass it.
if ! command -v gitleaks >/dev/null 2>&1; then
  echo "pre-commit: gitleaks not found on PATH. Install it (https://github.com/gitleaks/gitleaks) and commit again." >&2
  exit 1
fi
gitleaks git --pre-commit --staged --redact --verbose --exit-code 1 . \\
  || { echo "pre-commit: gitleaks found a possible secret in the staged changes. Commit blocked." >&2; exit 1; }
`;

const PNPM_LOCK = 'pnpm-lock.yaml';
/** An exact pnpm version, with an optional hash. The version goes into a `run:` line of the CI file, so nothing else may match. */
const EXACT_PNPM = /^pnpm@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)(?:\+[0-9A-Za-z.]+)?$/;

/** { version } of a pnpm app (version null: package.json names no exact one), or null for any other app. A packageManager field that names a manager wins over the lock files. */
export function pnpmOf(root) {
  const has = (f) => fs.existsSync(path.join(root, f));
  let field;
  try { field = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).packageManager; } catch { /* no package.json */ }
  const isPnpm = /^[a-z]+(@|$)/.test(typeof field === 'string' ? field : '') ? /^pnpm(@|$)/.test(field) : has(PNPM_LOCK) && !has('package-lock.json');
  return isPnpm ? { version: EXACT_PNPM.exec(field ?? '')?.[1] ?? null } : null;
}

/** Why CI cannot get the right pnpm, or null: a pnpm app, or a gate that runs pnpm, needs one exact version. */
const pnpmRefusal = (pnpm, gates) => ((pnpm ? pnpm.version === null : gates.some((g) => g.cmd === 'pnpm'))
  ? 'refusing: this app needs pnpm, and package.json names no exact pnpm version, so CI cannot install the same one. Set "packageManager": "pnpm@<x.y.z>". Nothing was written.'
  : null);

/** The install command CI needs before a gate: the frozen install with a lock file, a plain install with dependencies and none, else null (a dependency-free app). */
export function installCommand(root) {
  const pnpm = pnpmOf(root) !== null;
  if (fs.existsSync(path.join(root, pnpm ? PNPM_LOCK : 'package-lock.json'))) return pnpm ? 'pnpm install --frozen-lockfile' : 'npm ci';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (Object.keys(pkg.dependencies ?? {}).length + Object.keys(pkg.devDependencies ?? {}).length > 0) return pnpm ? 'pnpm install' : 'npm install';
  } catch { /* no package.json */ }
  return null;
}

function ciWorkflow(gates, install = null, pnpm = null) {
  const pnpmStep = pnpm ? `      - name: pnpm\n        run: npm install -g pnpm@${pnpm.version}\n` : '';
  const installStep = pnpmStep + (install ? `      - name: install\n        run: ${install}\n` : '');
  const runs = gates.length > 0
    ? gates.map((g) => `      - name: ${g.id}\n        run: ${[g.cmd, ...g.args].join(' ')}`).join('\n')
    : '      - name: no gate\n        run: echo "no gate is set: add pre_pr.app_gates to review-router.config.json" && exit 1';
  return `# .github/workflows/ci.yml. The job name "checks" is the status check of the branch rule.
name: ci
on:
  pull_request:
    branches: [main]
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  checks:
    runs-on: ubuntu-latest
    steps:
      - uses: ${CHECKOUT}
        with:
          persist-credentials: false
${installStep}${runs}
`;
}

const linesOf = (text) => new Set(text.split(/\r?\n/).map((l) => l.trim()));

/** The text of an ignore file after a merge of the missing lines, or null when none is missing. */
function mergedIgnore(existing, lines = IGNORE_LINES) {
  const have = linesOf(existing);
  const missing = lines.filter((l) => !have.has(l));
  if (missing.length === 0) return null;
  const base = existing.length === 0 || existing.endsWith('\n') ? existing : `${existing}\n`;
  return `${base}${missing.join('\n')}\n`;
}

const EXCLUDE_ROW = 'git info/exclude (this PC only)';
const ADDRESS_ROW = 'git config user.email (this folder only)';
const readIf = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

/**
 * { file, lines, tracked, stale, wide }: the exclude file that git reads for this folder (one file for all linked worktrees) and the lines it needs. A path that the
 * app tracks gets no line: git would hide each new file there with no word. A failed read counts as tracked. stale: the lines of an earlier run, or of a
 * person, for a path that the app tracks by now. wide: a line with no slash in front does the work already, but also in deeper folders of the app. The script
 * takes no line out and changes none, so a note names them.
 */
function excludePlan(base, git) {
  const isTracked = (line) => { const r = git(base, 'ls-files', '--', `:${line}`); return r.status !== 0 || r.stdout !== ''; };
  const tracked = EXCLUDE_LINES.filter(isTracked);
  const file = path.resolve(base, git(base, 'rev-parse', '--git-path', 'info/exclude').stdout.trim());
  const have = linesOf(readIf(file) ?? '');
  const stale = tracked.flatMap((l) => [l, l.slice(1)]).filter((l) => have.has(l));
  const free = EXCLUDE_LINES.filter((l) => !tracked.includes(l));
  const isWide = (l) => have.has(l.slice(1));
  return { file, lines: free.filter((l) => !isWide(l)), tracked, stale, wide: free.filter(isWide).map((l) => l.slice(1)) };
}

/** What a person must know about the exclude file: git hides a new file with no word, so each line that can do that to a file of the app is named. */
function excludeNotes({ file, tracked, stale, wide }) {
  const at = file.replace(/\\/g, '/');
  const open = tracked.filter((l) => !stale.includes(l) && !stale.includes(l.slice(1)));
  return [
    [stale, `the app tracks files behind ${stale.join(', ')}, and that line still hides each new file there. Take it out by hand of ${at}`],
    [open, `the app tracks files in ${open.join(', ')}: no exclude line there, so git shows each new file. When git:clean names a harness file there, add the folder of that file to ${at}`],
    [wide, `older lines with no slash in front stay as they are (${wide.join(', ')}). They also hide a folder of that name deeper in the app. When the app has one, put a slash in front of the line in ${at}`],
  ].filter(([lines]) => lines.length > 0).map(([, note]) => note);
}

/** Append the missing lines to the exclude file. It is never written again as a whole, so no line of another writer can go. */
function applyExclude({ file, lines }) {
  const existing = readIf(file) ?? '';
  const text = mergedIgnore(existing, lines);
  if (text === null) return 'unchanged';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, text.slice(existing.length));
    return 'lines added';
  } catch (e) { return `failed: ${e.code ?? 'no write'}`; }
}

const readAccounts = () => { try { return JSON.parse(fs.readFileSync(path.join(SCRIPT_ROOT, 'scripts', 'github', 'accounts.json'), 'utf8')); } catch { return {}; } };

/** The noreply address of the account that the owner in `name` maps to, or null. The caller never prints it. */
function noreplyOf(name, { authByOwner = {}, accounts = {} }) {
  const owner = name.split('/')[0].toLowerCase();
  const id = Object.entries(authByOwner).find(([k]) => k.toLowerCase() === owner)?.[1] ?? authByOwner._default;
  const account = accounts[id] ?? {};
  return [account.email, ...(account.emailAliases ?? [])].find((a) => NOREPLY.test(a ?? '')) ?? null;
}

const NO_ADDRESS = 'scripts/github/accounts.json has no noreply address for this account';

/** True when git config gives a noreply address in this folder, from any config level. */
const hasNoreply = (root, git) => NOREPLY.test(String(git(root, 'config', '--get', 'user.email')?.stdout ?? '').trim());

/** Set the address of the folder and read it back: another config level can still win. No result holds an address, and the text of a git error is left out for the same reason. */
function applyAddress(plan, git, accounts) {
  if (plan.address === 'noreply') return 'unchanged (a noreply address)';
  const address = noreplyOf(plan.name, accounts);
  if (address === null) return `failed: ${NO_ADDRESS}`;
  if (git(plan.root, 'config', '--local', 'user.email', address)?.status !== 0) return 'failed: git config';
  return hasNoreply(plan.root, git) ? 'set to the noreply address of the account' : 'failed: it is set, but another config level of git still gives another address';
}

/** The branch-rule body that is printed for Dave (never sent): a pull request with zero approvals and the contract's jobs green, no force push. */
export function branchRuleBody(checks = ['checks', 'gitleaks']) {
  return {
    required_status_checks: { strict: true, contexts: checks },
    enforce_admins: false,
    required_pull_request_reviews: { required_approving_review_count: 0 },
    restrictions: null,
    allow_force_pushes: false,
    allow_deletions: false,
  };
}

const indentOf = (line) => line.length - line.trimStart().length;
const yamlText = (raw) => /^(["'])(.*?)\1\s*(?:#.*)?$/.exec(raw)?.[2] ?? raw.replace(/\s+#.*$/, '').trim();

/** The lines of the `jobs:` block, without blank and comment lines. [] when the file has no such block. */
function jobLines(text) {
  const lines = String(text).split(/\r?\n/).filter((l) => l.trim() !== '' && !l.trim().startsWith('#'));
  const start = lines.findIndex((l) => /^jobs:\s*(#.*)?$/.test(l));
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => indentOf(l) === 0);
  return end < 0 ? rest : rest.slice(0, end);
}

/** The check-run name of one job (its `name:`, else its id), or null when only a run can tell: matrix, reusable workflow, expression, one-line map. */
function checkNameOf({ id, inline, body }) {
  if (inline || body.length === 0) return null;
  const own = body.filter((l) => indentOf(l) === indentOf(body[0])).map((l) => l.trim());
  if (own.some((l) => /^(strategy|uses):/.test(l))) return null;
  const named = own.find((l) => l.startsWith('name:'));
  if (!named) return id;
  const name = yamlText(named.slice('name:'.length).trim());
  return name === '' || name.includes('${{') || /^[>|]/.test(name) ? null : name;
}

/** The jobs of a workflow file: { names } are the check-run names that can be read, { unread } the ids of the others. No YAML library: this step has no dependency. */
export function workflowJobs(text) {
  const lines = jobLines(text);
  const jobs = [];
  for (const line of lines) {
    if (indentOf(line) > indentOf(lines[0])) { jobs.at(-1)?.body.push(line); continue; }
    const m = /^(["']?)([A-Za-z_][\w-]*)\1:(.*)$/.exec(line.trim());
    if (m) jobs.push({ id: m[2], inline: !/^\s*(#.*)?$/.test(m[3]), body: [] });
  }
  const read = jobs.map((job) => ({ id: job.id, name: checkNameOf(job) }));
  return { names: read.filter((j) => j.name !== null).map((j) => j.name), unread: read.filter((j) => j.name === null).map((j) => j.id) };
}

/** True when the `on:` of a workflow names pull_request: a word, a list or a map key. pull_request_target and a branch of that name do not count. */
export function runsOnPullRequest(text) {
  const lines = String(text).split(/\r?\n/).filter((l) => l.trim() !== '' && !l.trim().startsWith('#'));
  const start = lines.findIndex((l) => /^(["']?)on\1:/.test(l));
  if (start < 0) return false;
  const inline = lines[start].slice(lines[start].indexOf(':') + 1).replace(/#.*$/, '').trim();
  if (inline) return inline.replace(/[[\]{}"']/g, ' ').split(/[\s,:]+/).includes('pull_request');
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => indentOf(l) === 0 && !l.startsWith('-'));
  const block = end < 0 ? rest : rest.slice(0, end);
  const keyOf = (line) => line.trim().replace(/^-\s*/, '').split(/[:#]/)[0].trim().replace(/^["']|["']$/g, '');
  return block.some((l) => indentOf(l) === indentOf(block[0]) && keyOf(l) === 'pull_request');
}

/** The required checks of the two workflow files as they will be after an apply, with a note for each kept file and each job left out. */
function requiredChecksOf(base, writes, force) {
  const checks = [];
  const notes = [];
  for (const w of writes.filter((x) => x.path.startsWith('.github/workflows/'))) {
    const kept = w.status === 'differs' && !force;
    const text = kept ? readIf(path.join(base, w.path)) : w.content;
    const { names, unread } = workflowJobs(text);
    if (!runsOnPullRequest(text)) {
      notes.push(`the existing ${w.path} has no pull_request trigger: its jobs (${[...names, ...unread].join(', ') || 'none read'}) never report on a pull request and are not required`);
      continue;
    }
    checks.push(...names);
    if (kept) notes.push(`the existing ${w.path} stays: the contract names its jobs (${names.join(', ') || 'none read'})`);
    if (unread.length > 0) notes.push(`${w.path}: the check name of ${unread.join(', ')} cannot be read (matrix, reusable workflow, expression or one-line job); add it to required_checks by hand`);
  }
  const unique = [...new Set(checks)];
  if (unique.length === 0) notes.push('no CI job was read: the printed contract has no required check and is refused until you add one');
  return { checks: unique, notes };
}

/** The appRepos block of a new app, for Dave to add to the CCv3 config (review-status.mjs appContractOf reads it). reviewers none: no review bot for an app (Dave, typed 2026-12-27). */
export function appContractBlock(name, checks = ['checks', 'gitleaks']) {
  const entry = { remote: 'origin', required_checks: checks, reviewers: 'none', cli_review: false, migrations: 'none' };
  return { appRepos: { [name.toLowerCase()]: entry } };
}

/**
 * The steps of one pull request of this app, for the dev's own notes (card app-one-click). They are printed, never written into the app: they name a folder of this
 * machine. One question to Dave: the Land question. It comes before the ready step, because his Land click also marks the draft ready.
 */
export function pullRequestSteps({ root, name }) {
  const gh = 'C:/Users/dkhay/continuous-claude/scripts/github';
  const repo = name.toLowerCase();
  return [
    `Check: node ${gh}/pre-pr.mjs --body <file> --base main --wait-lock (in the app folder, at the head that you push)`,
    'Push: git push origin <branch>',
    `Open the draft, no question: gh api repos/${name}/pulls -X POST -F draft=true -F head=<branch> -F base=main -F body=@<file> -f title=<title> (alone in its command, from the app folder)`,
    `Land question, when the online checks are green: node ${gh}/ship-ask.mjs land --pr <N> --repo ${repo} --json`,
    `Ready, after the Land click, no question: gh pr ready <N> -R ${repo} (in a session that started in the app folder)`,
    `Wait for READY: node ${gh}/review-status.mjs <N> --repo ${repo}`,
    `Land: pwsh -File ${gh}/land-pr.ps1 -Pr <N> -Repo ${name} -RepoPath '${root.replace(/\\/g, '/')}' -Remote origin -NoSync (it stops when READY is not true: run it again then)`,
  ];
}

/** What each step for Dave looks like. Every one is printed, never run. */
function printOnlySteps({ root, name, key, checks }) {
  const body = JSON.stringify(branchRuleBody(checks));
  return [
    { id: 'branch-rule', dave: true, why: 'a GitHub repo setting: main needs a pull request and the jobs of the contract green, no force push',
      command: `gh api -X PUT repos/${name}/branches/main/protection --input branch-protection.json   (body: ${body})` },
    { id: 'register', dave: true, why: 'rule B6.2: a board entry for this repo, so the Open and Land taps apply and the lane board has a page',
      command: `node C:/Users/dkhay/.claude/scripts/lane.mjs project register ${root.replace(/\\/g, '/')} --key ${key}` },
    { id: 'contract', dave: true, why: 'READY and the land script refuse this repo until review-router.config.json on CCv3 main holds its entry. This step never writes the CCv3 tree. reviewers is "none": no bot reviews a pull request of this app. migrations is "none": give the folder rule if the app has migrations',
      command: `add to review-router.config.json in the CCv3 repo: ${JSON.stringify(appContractBlock(name, checks))}` },
    { id: 'land-flags', dave: true, why: 'the land script runs from the CCv3 checkout and needs the repo, its folder and its remote, and no sync of the CCv3 live copy',
      command: `pwsh -File scripts/github/land-pr.ps1 -Pr <N> -Repo ${name} -RepoPath ${root.replace(/\\/g, '/')} -Remote origin -NoSync` },
  ];
}

/**
 * The plan for one repo. Reads the target and the CCv3 config; writes nothing.
 * -> { root, name, key, gates, notes, refusal, writes: [{ path, content, status }], gitConfig, exclude, address, printOnly, pullRequestSteps }
 *    address: 'noreply' when `git config --get user.email` gives an address of that form already, else 'other'. The address itself is not in the plan.
 */
export function planInit({ root, name, gates: given = [], git = realGit, force = false }) {
  const base = path.resolve(root);
  const pnpm = pnpmOf(base);
  const refusal = refusalFor(base, git) ?? given.map(gateRefusal).find((r) => r !== null)
    ?? given.map((text) => shellWordRefusal(gateFromText(text, 0).cmd)).find((r) => r !== null)
    ?? given.map(plainRefusal).find((r) => r !== null) ?? null;
  const out = { root: base, name: name ?? 'OWNER/NAME', key: '', gates: [], notes: [], refusal, writes: [], gitConfig: [], printOnly: [], pullRequestSteps: [] };
  if (refusal) return out;
  const slug = (out.name.split('/').pop() || path.basename(base)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  out.key = slug || 'app';
  out.gates = detectGates(base, given);
  if (out.gates.length === 0) out.notes.push('no gate: package.json has no test script and no --gate was given; pre-pr app mode fails until pre_pr.app_gates has one');
  if (!name) out.notes.push('no --name: the printed steps say OWNER/NAME; pass --name owner/name');
  const ccv3 = JSON.parse(fs.readFileSync(path.join(SCRIPT_ROOT, 'review-router.config.json'), 'utf8'));
  const gitleaksYml = fs.readFileSync(path.join(SCRIPT_ROOT, '.github', 'workflows', 'gitleaks.yml'), 'utf8');
  const wantedConfig = `${JSON.stringify(buildAppConfig(out.gates, ccv3), null, 2)}\n`;
  // CI must run what pre-pr runs. A config that exists and differs stays (no --force), so CI follows the gates of that config.
  let ciGates = out.gates;
  const keptConfig = readIf(path.join(base, 'review-router.config.json'));
  if (keptConfig !== null && keptConfig !== wantedConfig && !force) {
    let kept = null;
    try { kept = JSON.parse(keptConfig)?.pre_pr?.app_gates; } catch { /* not JSON */ }
    if (!Array.isArray(kept) || kept.length === 0 || kept.some((g) => !g || typeof g.cmd !== 'string')) {
      out.refusal = 'the existing review-router.config.json has no usable pre_pr.app_gates, so the CI file cannot match it. Fix the file or pass --force to replace it. Nothing was written.';
      return out;
    }
    out.refusal = kept.map(keptGateRefusal).find((r) => r !== null) ?? null;
    if (out.refusal) return out;
    ciGates = kept.map((g) => ({ id: g.id, cmd: g.cmd, args: g.args ?? [], timeoutMs: g.timeoutMs }));
    out.gates = ciGates;
    out.notes.push('the existing review-router.config.json stays (no --force): CI follows its pre_pr.app_gates');
  }
  out.refusal = pnpmRefusal(pnpm, ciGates);
  if (out.refusal) return out;
  for (const g of ciGates.filter((x) => x.cmd === 'pnpm')) out.notes.push(`the gate "${[g.cmd, ...g.args].join(' ')}" runs in CI, but the local check cannot start pnpm on Windows: use "npm test" or a node command`);
  const wanted = {
    'review-router.config.json': wantedConfig,
    '.githooks/pre-commit': HOOK,
    '.github/workflows/ci.yml': ciWorkflow(ciGates, installCommand(base), pnpm),
    '.github/workflows/gitleaks.yml': gitleaksYml,
  };
  for (const f of FILES) {
    const existing = readIf(path.join(base, f));
    if (f === '.gitignore') {
      const merged = mergedIgnore(existing ?? '');
      out.writes.push({ path: f, content: merged ?? existing ?? '', status: existing === null ? 'new' : merged === null ? 'unchanged' : 'merge' });
    } else {
      out.writes.push({ path: f, content: wanted[f], status: existing === null ? 'new' : existing === wanted[f] ? 'unchanged' : 'differs' });
    }
  }
  out.gitConfig.push({ key: 'core.hooksPath', value: '.githooks' });
  out.exclude = excludePlan(base, git);
  out.notes.push(...excludeNotes(out.exclude));
  out.address = hasNoreply(base, git) ? 'noreply' : 'other';
  const required = requiredChecksOf(base, out.writes, force);
  out.notes.push(...required.notes);
  out.printOnly = printOnlySteps({ root: base, name: out.name, key: out.key, checks: required.checks });
  out.pullRequestSteps = pullRequestSteps({ root: base, name: out.name });
  return out;
}

/**
 * Write the plan. The only command it runs is `git config --local` in the target repo.
 * An existing file that differs is kept unless force. Returns one result per file and setting.
 */
export function applyInit(plan, { git = realGit, force = false, accounts = readAccounts() } = {}) {
  if (plan.refusal) throw new Error(plan.refusal);
  const results = [];
  for (const w of plan.writes) {
    const file = path.join(plan.root, w.path);
    if (w.status === 'unchanged') { results.push({ path: w.path, result: 'unchanged' }); continue; }
    if (w.status === 'differs' && !force) { results.push({ path: w.path, result: 'kept (differs; --force replaces it)' }); continue; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, w.content);
    if (w.path === '.githooks/pre-commit') { try { fs.chmodSync(file, 0o755); } catch { /* a platform with no mode bits */ } }
    results.push({ path: w.path, result: w.status === 'new' ? 'written' : w.status === 'merge' ? 'updated' : 'replaced' });
  }
  for (const c of plan.gitConfig) {
    const r = git(plan.root, 'config', '--local', c.key, c.value);
    results.push({ path: `git config ${c.key}`, result: r && r.status === 0 ? c.value : `failed: ${String(r?.stderr ?? 'no result').trim()}` });
  }
  results.push({ path: EXCLUDE_ROW, result: applyExclude(plan.exclude) }, { path: ADDRESS_ROW, result: applyAddress(plan, git, accounts) });
  return results;
}

/** What a dry run says about the address, from the account list that the apply reads. */
function dryAddress(plan, accounts) {
  if (plan.address === 'noreply') return 'unchanged (a noreply address)';
  return noreplyOf(plan.name, accounts) === null ? `would fail: ${NO_ADDRESS}` : 'would set the noreply address of the account';
}

/** What a dry run says about the two settings of this machine. */
const localSettingLines = (plan, accounts) => [
  `  ${EXCLUDE_ROW}: ${mergedIgnore(readIf(plan.exclude.file) ?? '', plan.exclude.lines) === null ? 'unchanged' : 'would add lines'}`,
  `  ${ADDRESS_ROW}: ${dryAddress(plan, accounts)}`,
];

/** True when a step of the apply failed. The written files stay, so a retry finishes the setup. */
export const hasFailure = (results) => (results ?? []).some((r) => String(r.result).startsWith('failed'));
export const exitCodeFor = (results) => (hasFailure(results) ? 1 : 0);

function usage() {
  return 'usage: node scripts/factory/factory-init.mjs --repo <folder> [--name owner/name] [--gate "cmd arg ..."]... [--apply] [--force] [--json]';
}

function parseArgs(argv) {
  const o = { gates: [], apply: false, force: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--repo') o.repo = argv[++i];
    else if (a === '--name') o.name = argv[++i];
    else if (a === '--gate') o.gates.push(argv[++i]);
    else if (a === '--apply') o.apply = true;
    else if (a === '--force') o.force = true;
    else if (a === '--json') o.json = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.repo) throw new Error('--repo <folder> is required');
  return o;
}

export function render(plan, results, apply, accounts = readAccounts()) {
  const lines = [`factory-init ${apply ? 'APPLY' : 'DRY RUN (nothing is written; add --apply)'} for ${plan.root.replace(/\\/g, '/')}`];
  lines.push('FILES:');
  for (const w of plan.writes) {
    const r = results?.find((x) => x.path === w.path);
    const what = r ? r.result : w.status === 'new' ? 'would write' : w.status === 'unchanged' ? 'unchanged' : w.status === 'merge' ? 'would add lines' : 'would keep (differs)';
    lines.push(`  ${w.path}: ${what}`);
  }
  if (results) lines.push(...results.filter((x) => x.path.startsWith('git ')).map((r) => `  ${r.path}: ${r.result}`));
  else lines.push(...localSettingLines(plan, accounts));
  if (plan.gates.length) lines.push(`GATES (pre_pr.app_gates): ${plan.gates.map((g) => [g.cmd, ...g.args].join(' ')).join('; ')}`);
  for (const n of plan.notes) lines.push(`NOTE: ${n}`);
  lines.push("PRINTED, NEVER RUN (each needs Dave's tap):");
  for (const p of plan.printOnly) lines.push(`  [${p.id}] needs Dave's tap: ${p.why}\n    ${p.command}`);
  lines.push('EACH PULL REQUEST (for the notes of the dev, never in the app repo; one question to Dave, the Land question):');
  plan.pullRequestSteps.forEach((s, i) => lines.push(`  ${i + 1}. ${s}`));
  return lines.join('\n');
}

function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { process.stderr.write(`${e.message}\n${usage()}\n`); return 2; }
  const plan = planInit({ root: o.repo, name: o.name, gates: o.gates, force: o.force });
  if (plan.refusal) { process.stdout.write(`${plan.refusal}\n`); return 1; }
  const results = o.apply ? applyInit(plan, { force: o.force }) : null;
  process.stdout.write(`${o.json ? JSON.stringify({ plan: { ...plan, writes: plan.writes.map((w) => ({ path: w.path, status: w.status })) }, results }, null, 2) : render(plan, results, o.apply)}\n`);
  if (hasFailure(results)) { process.stderr.write('factory-init: a step failed (see the lines above). The written files stay; run it again to finish.\n'); return exitCodeFor(results); }
  return 0;
}

const isMain = (() => {
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) process.exit(main());
