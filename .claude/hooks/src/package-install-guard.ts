#!/usr/bin/env node
/**
 * Package Install Security Guard (PreToolUse: Bash, PowerShell, shell-running MCP tools)
 *
 * Intercepts package install commands and blocks dangerous installs.
 * Protects against supply-chain attacks like:
 * - Typosquatting (requets -> requests)
 * - Known malicious versions (litellm 1.82.7/1.82.8)
 * - Suspiciously new packages (<24h = block, <7d = warn)
 * - Unpinned pip installs (pip, uv pip, python -m pip): every package needs an exact == pin
 *
 * Every executed segment is checked, so `cd x; pip install y` and `Set-Location x; ...` are seen.
 *
 * Output contract: ALWAYS exit 0. A block is the PreToolUse
 * {hookSpecificOutput:{permissionDecision:'deny'}} envelope from shared/output.ts.
 * (Until 2026-09-01 this hook printed its own JSON shape and exited 2, which
 * Claude Code reports as "hook error: No stderr output" and drops the reason.)
 *
 * Override: prefix command with SKIP_PACKAGE_GUARD=1
 */

import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'fs';
import { homedir } from 'os';
import { dirname, join, resolve } from 'path';
import https from 'https';
import http from 'http';
import { outputContinue, outputDeny } from './shared/output.js';
import {
  parseExecutable, executableView, normalizeEscapes, wrapperPayloadsFromSegments, stripQuotedStrings,
} from './shared/destructive-classifier.js';
import { isUnattended, overrideLocked, OVERRIDE_IGNORED_NOTE } from './shared/unattended.js';
import { checkTyposquat } from './shared/typosquat-detect.js';
import { logGuardDecision, logGuardError } from './shared/guard-log.js';
import { readShellCommand, mayRunUnderCmd } from './shared/shell-tools.js';
import { fileURLToPath } from 'url';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface PreToolUseInput {
  session_id: string;
  tool_name: string;
  cwd?: string;
  permission_mode?: string;
  agent_id?: string;
  tool_input: {
    command?: string;
    description?: string;
  };
}

interface PackageInfo {
  name: string;
  version: string | undefined;
}

type Ecosystem = 'pypi' | 'npm' | 'cargo' | 'go' | 'gem' | 'composer' | 'nuget' | 'brew' | 'chocolatey' | 'winget' | 'powershell' | 'conda' | null;

interface MaliciousCheckResult {
  blocked: boolean;
  reason?: string;
  warning?: string;
  /** The listed versions, set with the warning: the check was asked about no exact version. checkLocal denies on it for npm. */
  pins?: string[];
  /** The reason of the records that list those versions. */
  pinReason?: string;
  /**
   * Why the blocklist, or the record for this package, could not be read. `blocked: false` here does NOT mean "not listed": the check did not run.
   * A caller must ask (deny where no person can answer), never allow. checkLocal and main() do; any new caller must read this field.
   */
  unavailable?: string;
}

// ---------------------------------------------------------------------------
// Install command patterns
//
// Each entry: regex for the command prefix, ecosystem, and whether pip pins apply.
// Package arguments are the tokens after the matched prefix.
//
// For npm/yarn/pnpm/bun install: bare "install" (no package arg) is NOT
// a targeted install. We require at least one package-looking argument.
// ---------------------------------------------------------------------------

// An optional folder before a launcher: .venv\Scripts\pip.exe, "C:\Program Files\Python312\python.exe".
const DIR = String.raw`(?:&\s*)?(?:"[^"]*[\\/]|'[^']*[\\/]|[^\s"']*[\\/])?`;

interface InstallPattern {
  regex: RegExp;
  ecosystem: Exclude<Ecosystem, null>;
  /** pip forms: every package needs an exact == pin. Lockfile tools (uv add, poetry add) do not. */
  requirePin?: boolean;
}

// pip global options before `install` (-q, --disable-pip-version-check, --proxy URL).
// The value is never a word the flag arm also reads, so "--proxy --proxy" parses one way only: no backtracking blow-up.
const PIP_OPTS = String.raw`(?:\s+(?:--(?:proxy|log|cache-dir|timeout|retries|cert|client-cert|exists-action|trusted-host|python|use-feature|keyring-provider)\s+(?!-[-\w]+(?:=\S+)?(?!\S))\S+|-[-\w]+(?:=\S+)?))*`;
// Interpreter flags before `-m` (-I, -u, -X utf8, -W ignore) and the py launcher version (-3.12).
const PY_OPTS = String.raw`(?:\s+(?:-[XW]\s*\S+|-[IuBEsSOqbdv]+|-\d(?:\.\d+)?))*`;
// uv global options before the verb (G1): uv --directory DIR run, uv --project DIR pip install.
// Only the listed options: an unknown one may take a value (uv --preview-features run pip install x), so it asks.
// A value never starts with "-" ((?!-)), so "--directory --directory" parses one way only: no backtracking blow-up.
const UV_OPTS = String.raw`(?:\s+(?:--(?:directory|project|config-file|cache-dir|python|color|python-preference|allow-insecure-host|index-strategy)(?:=|\s+(?!-))\S+|(?:-[qv]+|-n|--(?:quiet|verbose|offline|no-cache|no-progress|no-config|native-tls))(?=\s|$)))*`;
// A variable as the interpreter (G3): $PYTHON, ${PY}, $env:PYTHON, "$PYTHON". A path that holds a variable ("$VENV/bin/python") is a DIR.
// ${PY:-python3} and other parameter expansions are one braced word too.
const PY_VAR = String.raw`["']?\$(?:\{[^}\s]+\}|(?:env:)?\w+)`;

/**
 * How the tokens after the verb are read.
 * - list: every non-flag token is a package (npm install a b, pip install a b).
 * - first: only the first non-flag token is a package; the rest is that tool's own argv (npx, uvx).
 * - lockfile: no package is named; the lockfile decides what installs (npm ci).
 * - create: as first, but the package that runs is create-<word> (npm init x, yarn create x).
 * - run: no positional is a package; only package flags name one (uv run --with x cmd).
 */
type InstallKind = 'list' | 'first' | 'lockfile' | 'create' | 'run';

/** Which flag table reads the arguments (F11: -f and -r mean different things per manager). */
type FlagDialect = 'pip' | 'node' | 'pyrunner' | 'other';

interface InstallPattern {
  /** Matches at the start of a segment, after leaders and VAR=value prefixes are stripped. */
  regex: RegExp;
  /** The same pattern found at any word start. A hit here with no `regex` hit is an install the guard cannot parse. */
  loose: RegExp;
  ecosystem: Exclude<Ecosystem, null>;
  /** pip forms: every package needs an exact == pin. Lockfile tools (uv add, poetry add) do not. */
  requirePin?: boolean;
  kind: InstallKind;
  flags: FlagDialect;
  /** go run: only a module@version token is remote; main.go and . are local files. */
  remoteOnly?: boolean;
  /** npx, npm exec, bunx: a bare name with a node_modules/.bin file runs that file and fetches nothing. */
  preferLocal?: boolean;
  /** npm exec: npm reads --package anywhere before --, so the command word is then not a package. */
  npmExec?: boolean;
  /** npm link: a path argument is a local folder, not a registry package. */
  localPaths?: boolean;
}

function installPattern(
  body: string,
  ecosystem: Exclude<Ecosystem, null>,
  opts: { requirePin?: boolean; kind?: InstallKind; flags?: FlagDialect; ignoreCase?: boolean; remoteOnly?: boolean; preferLocal?: boolean; npmExec?: boolean; localPaths?: boolean } = {},
): InstallPattern {
  const f = opts.ignoreCase ? 'i' : '';
  return {
    regex: new RegExp(`^${body}`, f),
    loose: new RegExp(String.raw`(?:^|[\s;&|({])${body}`, f),
    ecosystem,
    requirePin: opts.requirePin,
    kind: opts.kind ?? 'list',
    flags: opts.flags ?? 'other',
    remoteOnly: opts.remoteOnly,
    preferLocal: opts.preferLocal,
    npmExec: opts.npmExec,
    localPaths: opts.localPaths,
  };
}

// The verb ends at whitespace or the end of the text (\b would let `install` match `install-clean`).
const END = String.raw`(?=\s|$)`;
// A Node launcher, with an optional folder and Windows suffix: npm, C:\nodejs\npm.cmd, pnpm.ps1.
const bin = (name: string) => String.raw`${DIR}${name}(?:\.cmd|\.exe|\.ps1)?["']?`;
// Node global options before the verb (F10): npm --prefix DIR install, npm -g install, yarn --cwd DIR add.
// A value never starts with "-" (the -\S+ arm reads it), so "--prefix --prefix" parses one way only.
const NODE_OPTS = String.raw`(?:\s+(?:--(?:prefix|registry|cache|userconfig|globalconfig|loglevel|workspace|cwd|dir|filter|modules-folder|package)\s+(?!-)\S+|-C\s+(?!-)\S+|-\S+))*`;
// npm's own aliases (npm help install / ci / exec).
// npm also takes any unique prefix of a command name (npm lin, npm exe, npm upd): the prefixes are listed here.
const NPM_INSTALL = '(?:install|i|in|ins|inst|insta|instal|isnt|isnta|isntal|isntall|add|ad|install-test|install-t|install-te|install-tes|it)';
const NPM_CI = '(?:ci|clean-install|ic|install-clean|isntall-clean|install-ci-test|cit|clean-install-test|sit)';
// Verbs that fetch a newer version of a named package (F13 repair).
const NPM_UPDATE = '(?:update|updat|upda|upd|up|upgrade|upgrad|upgra|upgr|upg|udpate)';
// pip verbs that fetch and build packages; an sdist build runs its setup.py (F13 repair).
const PIP_VERBS = '(?:install|download|wheel)';

const INSTALL_PATTERNS: InstallPattern[] = [
  // Python (Windows runs Python.exe and PIP the same as python and pip, so these ignore case)
  installPattern(String.raw`${DIR}pip(?:3(?:\.\d+)?)?(?:\.exe)?["']?${PIP_OPTS}\s+${PIP_VERBS}${END}`, 'pypi', { requirePin: true, flags: 'pip', ignoreCase: true }),
  // -m and its module may be one word: python -mpip install x.
  installPattern(String.raw`${DIR}(?:python(?:3(?:\.\d+)?)?|py|${PY_VAR})(?:\.exe)?["']?${PY_OPTS}\s+-m\s*pip${PIP_OPTS}\s+${PIP_VERBS}${END}`, 'pypi', { requirePin: true, flags: 'pip', ignoreCase: true }),
  installPattern(String.raw`uv${UV_OPTS}\s+pip\s+install${END}`, 'pypi', { requirePin: true, flags: 'pip' }),
  installPattern(String.raw`uv${UV_OPTS}\s+add${END}`, 'pypi', { flags: 'pip' }),
  installPattern(String.raw`poetry\s+add${END}`, 'pypi', { flags: 'pip' }),
  // pdm add resolves from PyPI and writes a lockfile, like poetry add.
  installPattern(String.raw`${bin('pdm')}\s+add${END}`, 'pypi', { flags: 'pip' }),
  installPattern(String.raw`pipenv\s+install${END}`, 'pypi', { flags: 'pip' }),
  // Python runners and tool installs (F13): the first token is the package, the rest is its argv.
  installPattern(String.raw`(?:uvx|uv${UV_OPTS}\s+tool\s+(?:run|install)|pipx\s+(?:run|install))${END}`, 'pypi', { kind: 'first', flags: 'pyrunner' }),
  installPattern(String.raw`uv${UV_OPTS}\s+run${END}`, 'pypi', { kind: 'run', flags: 'pyrunner' }),

  // JavaScript / Node
  installPattern(String.raw`${bin('npm')}${NODE_OPTS}\s+${NPM_INSTALL}${END}`, 'npm', { flags: 'node' }),
  installPattern(String.raw`${bin('npm')}${NODE_OPTS}\s+${NPM_UPDATE}${END}`, 'npm', { flags: 'node' }),
  installPattern(String.raw`${bin('npm')}${NODE_OPTS}\s+${NPM_CI}${END}`, 'npm', { kind: 'lockfile', flags: 'node' }),
  installPattern(String.raw`${bin('npm')}${NODE_OPTS}\s+(?:exec|exe|x)${END}`, 'npm', { kind: 'first', flags: 'node', preferLocal: true, npmExec: true }),
  // npm link <name> installs the name from the registry when it is not installed yet.
  installPattern(String.raw`${bin('npm')}${NODE_OPTS}\s+(?:link|lin|ln)${END}`, 'npm', { flags: 'node', localPaths: true }),
  installPattern(String.raw`(?:${bin('npm')}${NODE_OPTS}\s+(?:create|creat|crea|cre|cr|init|ini|innit)|${bin('(?:yarn|pnpm|bun)')}${NODE_OPTS}\s+create)${END}`, 'npm', { kind: 'create', flags: 'node' }),
  installPattern(String.raw`${bin('yarn')}${NODE_OPTS}\s+(?:global\s+)?(?:add|up|upgrade)${END}`, 'npm', { flags: 'node' }),
  // A bare `yarn` / `yarn install` names no package. needsCheck counts it only when the command sets a registry (G2).
  // Its loose form never matches: `which yarn` and `echo yarn install` are not installs.
  { ...installPattern(String.raw`${bin('yarn')}${NODE_OPTS}(?:\s+install${END}|\s*$)`, 'npm', { flags: 'node' }), loose: /(?!)/ },
  installPattern(String.raw`${bin('pnpm')}${NODE_OPTS}\s+(?:add|install|i|update|up|upgrade)${END}`, 'npm', { flags: 'node' }),
  installPattern(String.raw`${bin('bun')}${NODE_OPTS}\s+(?:add|a|install|i|update)${END}`, 'npm', { flags: 'node' }),
  installPattern(String.raw`(?:${bin('npx')}|${bin('bunx')}|${bin('bun')}${NODE_OPTS}\s+x)${END}`, 'npm', { kind: 'first', flags: 'node', preferLocal: true }),
  // pnpx is pnpm dlx. These always fetch, even when a local bin of that name exists.
  installPattern(String.raw`(?:${bin('pnpx')}|${bin('yarn')}${NODE_OPTS}\s+dlx|${bin('pnpm')}${NODE_OPTS}\s+dlx)${END}`, 'npm', { kind: 'first', flags: 'node' }),
  // deno names its sources npm:x, jsr:x or a URL; the classifier asks on each of them.
  installPattern(String.raw`${bin('deno')}\s+(?:install|i|add)${END}`, 'npm', { flags: 'node' }),

  // Rust, Go, Ruby, PHP: matched so the guard can ask. It has no blocklist or age check for them.
  installPattern(String.raw`cargo\s+(?:add|install|binstall)${END}`, 'cargo'),
  // NuGet and Homebrew (G4): same policy as cargo, the guard has no blocklist, OSV or age check for them.
  // Up to 8 option words may come first (dotnet -d add package X), and up to 8 project words after add.
  // Both loops are bounded, so the loose scan stays linear: 1500 "dotnet add" words must not stall the hook.
  installPattern(String.raw`${bin('dotnet')}(?:\s+\S+){0,8}?\s+(?:add(?:\s+\S+){0,8}?\s+package|package\s+add|tool\s+(?:install|update|exec|run)|dnx)${END}`, 'nuget'),
  installPattern(String.raw`${bin('dnx')}${END}`, 'nuget', { kind: 'first' }),
  installPattern(String.raw`brew\s+(?:install|reinstall|upgrade)${END}`, 'brew'),
  installPattern(String.raw`go\s+(?:get|install)${END}`, 'go'),
  installPattern(String.raw`go\s+run${END}`, 'go', { remoteOnly: true }),
  installPattern(String.raw`gem\s+install${END}`, 'gem'),
  installPattern(String.raw`composer\s+require${END}`, 'composer'),
];

/**
 * Claude Code cancels a hook at its registered limit and then RUNS the command (measured 12-14, 2.1.346), so a late
 * verdict is no verdict. The guard answers within this time, counted from process start. Every registration's timeout
 * in settings.json.template must stay well above it.
 */
export const DEADLINE_MS = 7_000;
const LOOKUP_CONCURRENCY = 8;
const NOT_CHECKED = 'These packages were not checked';

/** An exact pip pin: name==1.2.3 or name===1.2.3, extras allowed, no wildcard or second clause. */
const EXACT_PIN = /^[A-Za-z0-9_.-]+(?:\[[^\]]*\])?===?[^=<>~!*,;\s]+$/;

/**
 * Per-dialect flag tables (F11). A flag in no table is standalone: it takes no value, so the next
 * token is read as a package. That is the fail-closed direction: an unknown flag costs a check.
 * - value: the next token (or the text after `=`) is a value, not a package.
 * - pkg: the value IS a package (npx -p X, uvx --from X).
 * - source: the value is a file or folder; a remote one (URL, VCS) asks.
 * - index: a custom package index; the checks read the public registry, so it asks.
 * - extra: the value is one more package, and the first positional is still a package (uvx --with X tool).
 * - bare: a known flag that takes no value. A runner (npx, uvx) asks on a flag in no table, because
 *   that flag may take the next word as its value and the package would go unchecked.
 */
interface FlagTable { value: Set<string>; pkg: Set<string>; source: Set<string>; index: Set<string>; extra: Set<string>; bare: Set<string> }

const PIP_VALUE = [
  // uv global options (uvx --directory DIR tool, uvx --color never tool)
  '--directory', '--project', '--color', '--python-preference', '--allow-insecure-host',
  '-t', '--target', '--prefix', '--root', '--src',
  // pip and uv pip (a value here is not a package; the pin check would deny it)
  '--trusted-host', '--python', '-p', '--python-version', '--platform', '--abi', '--implementation',
  '--timeout', '--retries', '--proxy', '--cert', '--client-cert', '--cache-dir', '--log',
  '--upgrade-strategy', '--progress-bar', '--exists-action', '--report', '-C', '--config-settings',
  '--index-strategy', '--resolution', '--prerelease', '--keyring-provider', '--root-user-action',
];
const PIP_SOURCE = ['-r', '--requirement', '-c', '--constraint', '-e', '--editable', '--with-requirements', '--with-editable'];
// A config file can set the index, so it asks the same as an index flag.
const PIP_INDEX = ['-i', '--index-url', '--extra-index-url', '--index', '--default-index', '-f', '--find-links', '--source', '--config-file'];
// '--' ends the runner's own options; the word after it is the package.
const PY_BARE = [
  '--',
  '-q', '--quiet', '-v', '--verbose', '-n', '--no-cache', '--offline', '--isolated', '--refresh', '-U', '--upgrade',
  '--force', '--native-tls', '--no-config', '--no-progress', '--preview', '-e', '--editable', '--include-deps',
];

const none = () => new Set<string>();
const FLAG_TABLES: Record<FlagDialect, FlagTable> = {
  pip: { value: new Set(PIP_VALUE), pkg: none(), source: new Set(PIP_SOURCE), index: new Set(PIP_INDEX), extra: none(), bare: none() },
  // Only --from and --spec name the package that runs; --with adds one more (F11/F13 repair).
  pyrunner: {
    value: new Set(PIP_VALUE), pkg: new Set(['--from', '--spec']), source: new Set(PIP_SOURCE.filter((f) => f !== '-e' && f !== '--editable')),
    index: new Set(PIP_INDEX), extra: new Set(['--with', '-w']), bare: new Set(PY_BARE),
  },
  node: {
    value: new Set([
      '--prefix', '--cache', '--tag', '--workspace', '-w', '--filter',
      '--dir', '--cwd', '--loglevel', '--omit', '--include', '--save-prefix', '--modules-folder',
      '--network-concurrency', '-C', '--call', '-c', '--node-options', '--shell', '--script-shell',
    ]),
    pkg: new Set(['-p', '--package']),
    source: none(),
    // A user or global config file can set the registry (F11 repair).
    index: new Set(['--registry', '--userconfig', '--globalconfig']),
    extra: none(),
    bare: new Set([
      '--', '-y', '--yes', '--no', '-q', '--quiet', '-s', '--silent', '--ignore-existing', '--no-install',
      '--prefer-offline', '--prefer-online', '--offline', '-g', '--global', '-D', '--dev', '-E', '--exact',
    ]),
  },
  other: { value: none(), pkg: none(), source: none(), index: none(), extra: none(), bare: none() },
};

// ---------------------------------------------------------------------------
// Exported detection functions
// ---------------------------------------------------------------------------

/**
 * Determine if a command is a package install command with named packages.
 * Returns false for bare installs (npm install, yarn install) and
 * requirements-file installs (pip install -r requirements.txt).
 */
export function isPackageInstallCommand(command: string): boolean {
  return extractPackageNames(command).length > 0;
}

/**
 * Identify the package ecosystem from a command string.
 */
export function parseEcosystem(command: string): Ecosystem {
  return matchInstall(command)?.pattern.ecosystem ?? null;
}

/**
 * Extract package names (and optional versions) from an install command.
 */
export function extractPackageNames(command: string): PackageInfo[] {
  return analyzeInstall(command)?.packages ?? [];
}

/**
 * The pip packages in an install command that lack an exact == pin. Empty for every other
 * installer: uv add and poetry add write a lockfile, npm is out of scope.
 */
export function unpinnedPipPackages(command: string): string[] {
  const install = analyzeInstall(command);
  if (!install?.pattern.requirePin) return [];
  return install.named
    .filter(({ raw }) => !EXACT_PIN.test(pipSpec(raw)))
    .map(({ pkg }) => pkg.name);
}

/** A pip requirement without its PEP 508 marker and spaces: "requests >= 2; python_version>'3'" -> requests>=2. */
function pipSpec(token: string): string {
  return token.split(';')[0].replace(/\s+/g, '');
}

// corepack runs a manager: with a folder (/usr/local/bin/corepack, C:\nodejs\corepack.cmd) and a Windows suffix. One word, so linear.
const COREPACK = String.raw`(?:[^\s"']*[\\/])?corepack(?:\.(?:cmd|exe|ps1))?`;

// What runs a command without being it (F10). Each leader takes its own flags and values.
// A flag value never starts with "-" ((?!-)), so "-s -s" parses one way only: no exponential backtracking.
const LEADER = new RegExp(String.raw`^(?:(?:${[
  String.raw`sudo(?:\s+(?:-[ugCDhpRrTt]\s+(?!-)\S+|-\S+))*`,
  String.raw`doas(?:\s+-u\s+\S+)?`,
  String.raw`env(?:\s+(?:-[uCS]\s+(?!-)\S+|-\S+))*`,
  String.raw`timeout(?:\s+(?:-[sk]\s+(?!-)\S+|-\S+))*\s+\d+(?:\.\d+)?[smhd]?`,
  String.raw`nice(?:\s+-n\s+-?\d+|\s+-\d+)?`,
  String.raw`exec(?:\s+-a\s+\S+|\s+-[cl]+)*`,
  'time', 'nohup', 'command', 'builtin', COREPACK,
].join('|')})\s+|[{(]\s*)+`);

/** Drop what runs a command without being it: sudo, env, timeout, exec, time, nohup, a brace or parenthesis. */
function stripLeaders(segment: string): string {
  return segment.trim()
    // One optional flag and a word start keep this linear: -corepack repeated took seconds.
    .replace(new RegExp(String.raw`((?:^|\s)${COREPACK}["']?\s+(?:-\S+\s+)?["']?)(npm|npx|pnpm|pnpx|yarnpkg|yarn)@[^\s"']+`, 'i'),
      (_, head: string, name: string) => head + (name.toLowerCase() === 'yarnpkg' ? 'yarn' : name))
    .replace(LEADER, '').replace(/\s*[})]\s*$/, '');
}

/** Strip leaders and VAR=value prefixes in any order: FOO=1 sudo env BAR=2 timeout 60 npm install x. */
function stripPrefixes(command: string): string {
  let s = command.trim();
  for (let prev = ''; s !== prev;) {
    prev = s;
    s = stripLeaders(stripEnvPrefix(s)).trim();
  }
  return s;
}

/** One install segment to check, and the folder it runs in (null: the guard cannot tell). */
export interface InstallPlan { segment: string; cwd: string | null; tool: string }

/**
 * The executed segments of a Bash or PowerShell command that the guard must check. Text blocks that
 * only write text (a literal heredoc, a PowerShell here-string) are dropped and escapes resolved
 * first, as the destructive guard does. Also splits $(...) and shell-wrapper payloads
 * (bash -c "...", powershell -Command "..."). Fails open to the whole command on a parser error.
 */
export function installSegments(command: string, tool = 'Bash', depth = 0): string[] {
  return installPlans(command, tool, null, depth).map((p) => p.segment);
}

// A pure file-descriptor redirection, one whole word: N>&M, >&N, N>&- (dup or close), or a redirect
// to /dev/null ($null in PowerShell). The fd is digits, `*` (PowerShell all streams) or, for `&>`, the `&`.
// No other target is removed: `2>err.log`, `2>$FD`, `2>&$FD` and `> out.txt` stay and still ask.
// `&>` reaches this strip only for `/dev/null`. parseExecutable keeps `&>file` in one segment, so
// `&>log` stays as typed and the words after its target stay with the command.
const FD_REDIRECT_BASH = /(?:(?:\d+)?>>?&(?:\d+|-)|(?:\d+|&)?>>?[ \t]*\/dev\/null)(?=[\s;|&)]|$)/y;
const FD_REDIRECT_PWSH = /(?:(?:\d+|\*)?>>?&(?:\d+|-)|(?:\d+|\*)?>>?[ \t]*(?:\/dev\/null|\$null))(?=[\s;|&)]|$)/y;

/**
 * Remove pure fd redirections from the executable view before it is split into segments, so the `&`
 * of `2>&1` does not cut the word and leave `2>` as an install source. Raw-text and fail closed:
 * a token goes only when it starts a word (after start or whitespace), is outside quotes, and is not
 * escaped. The escape is `\` in Bash and a backtick in PowerShell. An open quote keeps the rest of the
 * text. Everything else stays as typed.
 */
export function stripFdRedirects(text: string, tool = 'Bash'): string {
  const ps = tool === 'PowerShell';
  const re = ps ? FD_REDIRECT_PWSH : FD_REDIRECT_BASH;
  const esc = ps ? '`' : '\\';
  let out = '';
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === esc && quote !== "'") { out += c + (text[i + 1] ?? ''); i++; continue; }
    if (quote) { if (c === quote) quote = null; out += c; continue; }
    if (c === '"' || c === "'") { quote = c; out += c; continue; }
    if (i === 0 || /\s/.test(text[i - 1])) {
      re.lastIndex = i;
      const m = re.exec(text);
      if (m) { i += m[0].length - 1; continue; }
    }
    // `npm ci&>/dev/null` or `bash -c&>/dev/null "..."`: the `&>` is glued to a word. Drop the redirect, keep a blank.
    if (!ps && c === '&' && text[i + 1] === '>' && i > 0 && !/[\s&|]/.test(text[i - 1])) {
      re.lastIndex = i;
      const m = re.exec(text);
      if (m) { out += ' '; i += m[0].length - 1; continue; }
    }
    out += c;
  }
  return out;
}

// pwsh/powershell -EncodedCommand: the argument is base64 of UTF-16LE text that the shell runs as a -Command string.
// Raw words, no lexer: the flag is any prefix of -EncodedCommand (-e, -en, -enc, -EncodedC) or the alias -ec, after a pwsh or
// powershell word anywhere in the segment (a path, .exe, a launcher, Start-Process -ArgumentList "-enc","X"). A -File or -Command
// flag ends the scan: what follows is the script's arguments, or the wrapper's own payload.
const PWSH_WORD = /^(?:pwsh|powershell)$/;
const ENCODED_FLAG = /^[-/]([a-z]+)(?:[:=]([\s\S]*))?$/i;
// Decoded payloads read per segment. More than this asks: a real command holds one.
const ENCODED_MAX = 8;

function isEncodedFlag(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === 'ec' || 'encodedcommand'.startsWith(lower);
}

function endsEncodedScan(name: string): boolean {
  const lower = name.toLowerCase();
  return 'file'.startsWith(lower) || 'command'.startsWith(lower) || lower === 'cwa' || 'commandwithargs'.startsWith(lower);
}

/** The text a -EncodedCommand value holds (UTF-16LE in base64), or null when it is not valid, or empty. */
function decodeEncodedCommand(raw: string): string | null {
  const value = raw.replace(/^["']|["']$/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) return null;
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length % 2 !== 0) return null;
  const text = bytes.toString('utf16le');
  return text.trim() === '' || text.includes('\u0000') ? null : text;
}

/**
 * The decoded -EncodedCommand payloads of a segment, and whether some -EncodedCommand could not be read
 * (no value, not base64, odd byte count, empty or a NUL in the text): fail closed.
 */
function encodedCommands(segment: string): { payloads: string[]; bad: boolean } {
  const whole = scanEncodedCommands(segment);
  if (!/[\r\n]/.test(segment)) return whole;
  // The tokenizer reads a newline as part of a word, so a command that follows one (text the parser could not split) hides its shell name.
  // Read each line too and join the results: a union only adds payloads and failures, so it is never more permissive.
  const payloads = new Set(whole.payloads);
  let bad = whole.bad;
  for (const line of segment.split(/\r\n|\n|\r/)) {
    const part = scanEncodedCommands(line);
    bad = bad || part.bad;
    part.payloads.forEach((text) => payloads.add(text));
  }
  return { payloads: [...payloads].slice(0, ENCODED_MAX), bad: bad || payloads.size > ENCODED_MAX };
}

function scanEncodedCommands(segment: string): { payloads: string[]; bad: boolean } {
  // Cheap gate: quotes, backslashes, backticks and carets inside the shell name (p"w"sh, pw\sh) are dropped first.
  if (!/pwsh|powershell/i.test(segment.replace(/[\\'"`^]/g, ''))) return { payloads: [], bad: false };
  const words = tokenize(stripPrefixes(segment)).flatMap((w) => w.split(',')).filter(Boolean);
  const payloads: string[] = [];
  let bad = false;
  let inShell = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i].replace(/^[({]+(?=.)/, '');
    if (PWSH_WORD.test(commandName(w)) || PWSH_WORD.test(commandName(w.replace(/\\/g, '')))) {
      inShell = !(i > 0 && LOOKUP.test(words[i - 1]));
      continue;
    }
    const m = inShell ? ENCODED_FLAG.exec(w) : null;
    if (!m) continue;
    if (endsEncodedScan(m[1])) { inShell = false; continue; }
    if (!isEncodedFlag(m[1])) continue;
    const value = m[2] !== undefined ? m[2] : words[++i];
    const text = value === undefined ? null : decodeEncodedCommand(value);
    if (text === null || payloads.length >= ENCODED_MAX) bad = true;
    else payloads.push(text);
  }
  return { payloads, bad };
}

// iex and Invoke-Expression run a string. Its parameter is -Command (or none), so the argument words are the command text.
const IEX_WORD = /^(?:iex|invoke-expression)$/i;
const IEX_COMMAND_FLAG = /^-c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?$/i;

/** The command text an iex / Invoke-Expression segment runs (its string arguments, joined by a space), or null. */
function iexPayload(segment: string): string | null {
  const words = tokenize(stripPrefixes(segment));
  if (words[0] === '&') words.shift();
  if (!IEX_WORD.test(words[0] ?? '')) return null;
  const text = words.slice(1).filter((w) => !IEX_COMMAND_FLAG.test(w)).join(' ').trim();
  return text === '' ? null : text;
}

// A command that only writes its argument text: its words are the string a following iex runs.
const PIPE_TEXT_WRITER = /^(?:echo|write-output|write-host|printf)$/i;

/**
 * Quoted strings joined by `+` ('npm i'+'nstall x'), read as the one string they build. Raw text, no lexer: it only
 * joins two quoted pieces (the closing quote of the second piece wins) and repeats until no join is left. Each pass
 * joins every disjoint pair (flag g), so the piece count halves per pass and 64 passes cover any chain. Joined text
 * can only make an install pattern appear, so reading it never loosens a verdict.
 */
function joinConcat(text: string): string {
  let out = text;
  for (let i = 0; i < 64; i++) {
    const next = out.replace(/(["'])((?:(?!\1).)*)\1[ \t]*\+[ \t]*(["'])((?:(?!\3).)*)\3/g, '$1$2$4$1');
    if (next === out) break;
    out = next;
  }
  return out;
}

// A whole PowerShell here-string: @'<newline>text<newline>'@ or the @" form. Group 2 is the text.
const HERE_STRING_ONLY = /^@(['"])[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\1@$/;

/** The literal text one segment writes to its pipeline (a quoted string, a here-string, echo/Write-Output text), or null. */
function literalText(previous: string): string | null {
  const before = stripPrefixes(stripLeaders(joinConcat(previous).trim().replace(/^@(?=\()/, '')));
  const here = HERE_STRING_ONLY.exec(before);
  if (here) return here[2].trim() === '' ? null : here[2];
  const prior = tokenize(before);
  if (prior[0] === '&') prior.shift();
  let text: string[];
  if (PIPE_TEXT_WRITER.test(prior[0] ?? '')) text = prior.slice(1).filter((w) => !w.startsWith('-'));
  else if (/^@?["']/.test(before)) text = prior;
  else return null;
  const joined = text.join(' ').trim();
  return joined === '' ? null : joined;
}

/**
 * The texts a bare iex / Invoke-Expression segment runs when a string is piped into it ("npm install x" | iex,
 * echo "npm i x" | iex, @'..'@ | iex), read from EVERY segment before it. A pass-through cmdlet between the string and
 * iex (Out-String, ForEach-Object, %) changes nothing: no cmdlet is named, every earlier literal counts. The parser drops
 * which operator cut the segments, so `echo "npm i x"; iex` reads the same way: that is stricter, never looser. A variable,
 * (Get-Content f) and (iwr url) are not literal strings: they give no text and stay as they were.
 */
function pipedIexTexts(segment: string, earlier: string[]): string[] {
  const words = tokenize(stripPrefixes(segment));
  if (words[0] === '&') words.shift();
  if (!IEX_WORD.test(words[0] ?? '') || iexPayload(segment) !== null) return [];
  return earlier.map(literalText).filter((t): t is string => t !== null);
}

/**
 * Whether an iex / Invoke-Expression segment runs text the guard did not read: a bare iex with no literal string piped
 * into it, or with a script block that holds a manager word before it (a script block or a variable made the text), or an
 * argument that holds a variable (iex $a).
 */
function iexRunsUnreadText(segment: string, earlier: string[]): boolean {
  const words = tokenize(stripPrefixes(segment));
  if (words[0] === '&') words.shift();
  if (!IEX_WORD.test(words[0] ?? '')) return false;
  const direct = iexPayload(segment);
  if (direct !== null) return direct.includes('$');
  // A script block before iex can replace the text of an earlier literal or emit a variable: unread. Only a plain
  // pass-through block ({ $_ } or { $PSItem }) changes nothing. Any other block text fails closed.
  const hasOwnBlock = (s: string) => s.replace(/\{\s*(?:\$_|\$PSItem)\s*\}/gi, '').includes('{');
  return pipedIexTexts(segment, earlier).length === 0 || earlier.some(hasOwnBlock);
}

/** One plan per segment text: the same literal read twice (an upstream string and a here-string body) asks once. */
function uniqueBySegment(plans: InstallPlan[]): InstallPlan[] {
  const seen = new Set<string>();
  return plans.filter((p) => (seen.has(p.segment) ? false : (seen.add(p.segment), true)));
}

// PowerShell keeps a here-string in a variable ($h = @'..'@). executableView drops that block, so its text is read raw.
const ASSIGNED_HERE_STRING = /^[ \t]*\$[\w:]+[ \t]*=[ \t]*@(['"])[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\1@/gm;
// An iex word anywhere in raw text, with quotes and escapes removed too (i"e"x).
const IEX_ANYWHERE = /(?<![\w-])(?:iex|invoke-expression)(?![\w-])/i;

/** An iex word anywhere in raw text, read as it is and with quotes and escapes removed. */
function hasIexWord(command: string): boolean {
  return IEX_ANYWHERE.test(command) || IEX_ANYWHERE.test(command.replace(/[\\'"`^]/g, ''));
}

/** The bodies of `$var = @'..'@` here-strings, when the command also has an iex word anywhere. No variable is tracked: fail closed. */
function assignedHereStringBodies(command: string): string[] {
  if (!hasIexWord(command)) return [];
  return [...command.matchAll(ASSIGNED_HERE_STRING)].map((m) => m[2]).filter((body) => body.trim() !== '');
}

/**
 * A manager word anywhere in raw text, read as it is, joined (np'+'m) and with quotes and escapes removed. It reads no
 * cmdlet and no variable: a string in a script block or a variable that iex runs ($a='npm install x'; iex $a) is not read,
 * so an iex word plus a manager word in one command must ask.
 */
function hasManagerWord(command: string): boolean {
  const joined = joinConcat(command).toLowerCase();
  return [joined, joined.replace(/[\\'"`^]/g, '')].some((text) => RC_GATE_NAMES.test(text) || RC_GATE_SHORT.test(text));
}

/** A pipe into iex or Invoke-Expression, read raw. The catch path of installPlans uses it: an unread command must ask. */
const PIPE_INTO_IEX = /\|\s*(?:&\s*)?(?:iex|invoke-expression)(?![\w-])/i;

/**
 * Every payload the guard decodes from -EncodedCommand in a command, nested ones too (depth 3). Used only to read
 * registry or index text a decoded payload holds: installPlans reads the decoded installs itself.
 */
function decodedTexts(command: string, tool: string, depth = 0): string[] {
  if (depth >= 3 || !ENCODED_HINT.test(command)) return [];
  try {
    const { segments, substitutions } = parseExecutable(normalizeEscapes(stripFdRedirects(executableView(command, tool), tool), tool));
    const own = segments.flatMap((s) => encodedCommands(s).payloads);
    const nested = [...substitutions, ...wrapperPayloadsFromSegments(segments)].flatMap((text) => decodedTexts(text, tool, depth + 1));
    return [...own, ...own.flatMap((text) => decodedTexts(text, 'PowerShell', depth + 1)), ...nested];
  } catch {
    return [];
  }
}
// A cheap gate before decodedTexts parses the command: a shell word and a flag that starts with -e or /e.
const ENCODED_HINT = /(?:pwsh|powershell)[\s\S]*[-/]e/i;

/**
 * installSegments, with the folder every segment runs in (`cwd`, from localBinCwd; null: not known).
 * When the whole command sets a registry or index (npm config set registry, export npm_config_registry=),
 * a bare install is a segment too: it installs from that registry (G2).
 * An iex string, a -Command payload and a decoded -EncodedCommand payload are plans of their own. The decoded text
 * can hold a cd the folder check never saw, so its plans have no folder (null).
 */
export function installPlans(command: string, tool = 'Bash', cwd: string | null = null, depth = 0, configured?: boolean): InstallPlan[] {
  const config = configured ?? configMarkersIn([command, ...decodedTexts(command, tool)].join('\n'), tool);
  try {
    const { segments, substitutions } = parseExecutable(normalizeEscapes(stripFdRedirects(executableView(command, tool), tool), tool));
    const found: InstallPlan[] = [];
    const viaIex: InstallPlan[] = [];
    let unreadIex = false;
    for (const [k, raw] of segments.entries()) {
      const segment = stripLeaders(raw);
      // An iex string that holds an install is covered by that plan, so the segment does not ask twice. An override prefix stays on the iex segment.
      const inner = depth < 3 && !checkOverride(segment) ? iexSegmentPlans(segment, segments.slice(0, k), tool, cwd, depth + 1, config) : [];
      viaIex.push(...inner);
      if (depth < 3 && !checkOverride(segment) && iexRunsUnreadText(segment, segments.slice(0, k))) unreadIex = true;
      if (inner.length === 0 && (needsCheck(segment, tool, config) || encodedCommands(segment).bad)) found.push({ segment, cwd, tool });
      // Each unwrap is shorter than the last, so the bound is only a backstop.
      const wrapped = depth < 16 && !checkOverride(segment) ? wrappedManager(segment) : null;
      // The wrapped manager runs in the folder of the runner (a runner folder flag already made cwd null: localBinCwd).
      if (wrapped !== null) found.push(...installPlans(wrapped, tool, cwd, depth + 1, config));
    }
    if (depth >= 3) return found;
    const nested = [...substitutions, ...wrapperPayloadsFromSegments(segments)];
    const decoded = segments.flatMap((s) => encodedCommands(s).payloads);
    const hereStrings = assignedHereStringBodies(command).flatMap((body) => iexPlans(body, tool, cwd, depth + 1, config));
    // Fail closed on raw text: an iex that ran no readable string (script block, variable) beside a manager word asks.
    const unread = unreadIex && hasIexWord(command) && hasManagerWord(command);
    return [
      ...found,
      ...(unread && !checkOverride(command) ? [{ segment: command.trim(), cwd: null, tool }] : []),
      ...uniqueBySegment([...viaIex, ...hereStrings]),
      ...nested.flatMap((text) => installPlans(text, tool, cwd, depth + 1, config)),
      ...decoded.flatMap((text) => installPlans(text, 'PowerShell', null, depth + 1, config || undefined)),
    ];
  } catch {
    // A parser error (a heredoc delimiter too long for its RegExp) leaves the command unread. Fail closed: a command that
    // may hold an encoded PowerShell command, or that needs a check, asks. Its segment is the raw text.
    const encoded = encodedCommands(command);
    const risky = needsCheck(command, tool, config) || encoded.bad || encoded.payloads.length > 0 || mayEncode(command) || pipesIntoIex(command);
    return risky ? [{ segment: command.trim(), cwd: null, tool }] : [];
  }
}

/**
 * The plans of one iex / Invoke-Expression segment: the text in its arguments, or the literal strings piped into a bare iex.
 * A concatenation in the arguments is read joined; when the joined read finds no plan, the plain read is used, so this adds, never drops.
 */
function iexSegmentPlans(segment: string, earlier: string[], tool: string, cwd: string | null, depth: number, configured: boolean): InstallPlan[] {
  const direct = iexPayload(segment);
  if (direct === null) return uniqueBySegment(pipedIexTexts(segment, earlier).flatMap((text) => iexPlans(text, tool, cwd, depth, configured)));
  const joined = iexPayload(joinConcat(segment));
  const joinedPlans = joined !== null && joined !== direct ? iexPlans(joined, tool, cwd, depth, configured) : [];
  return joinedPlans.length > 0 ? joinedPlans : iexPlans(direct, tool, cwd, depth, configured);
}

/**
 * The plans of the text an iex runs. That text is PowerShell, whatever the outer tool is (a backtick before a letter is an escape),
 * so under another tool it is read both ways and the plans are joined: a union only adds plans, so it is never looser than either read.
 */
function iexPlans(text: string, tool: string, cwd: string | null, depth: number, configured: boolean): InstallPlan[] {
  const own = installPlans(text, tool, cwd, depth, configured);
  if (tool === 'PowerShell') return own;
  const seen = new Set(own.map((plan) => plan.segment));
  return [...own, ...installPlans(text, 'PowerShell', cwd, depth, configured).filter((plan) => !seen.has(plan.segment))];
}

/** A pipe into iex, read raw and with quotes and escapes removed (| i"e"x). */
function pipesIntoIex(text: string): boolean {
  return PIPE_INTO_IEX.test(text) || PIPE_INTO_IEX.test(text.replace(/[\\'"`^]/g, ''));
}

/** Text that may run an -EncodedCommand: a shell name and a flag that starts with -e or /e, read raw and with quotes and escapes removed. */
function mayEncode(text: string): boolean {
  return ENCODED_HINT.test(text) || ENCODED_HINT.test(text.replace(/[\\'"`^]/g, ''));
}

/** Registry, index or config text in a command (indexConfigMarkers, persistentConfigMarkers, rawConfigMarkers): a bare install then installs from it. */
function configMarkersIn(text: string, tool: string): boolean {
  return indexConfigMarkers(text).length > 0 || persistentConfigMarkers(text, tool).length > 0 || rawConfigMarkers(text).length > 0;
}

// The guard follows no cd (round 4: two verify rounds found a cd-follow bypass each, e.g. PowerShell Set-Location @zz splats).
// Text that may move the folder, read raw and with quotes and escapes removed (c''d, c\d, "cd"), makes the folder unknown.
const MAY_MOVE_WORD = /\b(?:cd|pushd|popd|chdir|sl|set-location|push-location|pop-location|source|eval|iex|invoke-expression)\b|(?:^|\s)\.\s|(?:^|\s)-(?:wd|wo\w*)(?=[\s:=]|$)/i;
// pwsh -WorkingDirectory / -wd (any case, any prefix from -wo) is in MAY_MOVE_WORD.
// A folder option (env -C, git -C, sudo -D, npm --prefix, yarn --cwd, pnpm --dir), npm's prefix setting, or an expansion ($X, ${X}, `x`).
// Case-sensitive: bash -c and npx -c take a command, not a folder.
const MAY_MOVE_OTHER = /(?:^|\s)(?:-[CD]|--chdir|--prefix|--cwd|--dir|--directory)(?=[\s=]|$)|(?:^|\s)-[CD]\S|[$`]/;

function mayMoveFolder(text: string): boolean {
  // A line continuation (backslash, newline) joins words: c\<LF>d runs cd.
  const plain = text.replace(/\\\r?\n/g, '').replace(/[\\'"`^]/g, '');
  return MAY_MOVE_WORD.test(text) || MAY_MOVE_WORD.test(plain) || MAY_MOVE_OTHER.test(text) || /npm_config_prefix/i.test(text);
}

// npm global mode looks in the global .bin, not node_modules/.bin, so the local bin does not count.
const GLOBAL_MODE = /(?:^|\s)(?:-g|--global|--location[=\s]+global)(?=\s|$)|npm_config_global|npm_config_location/i;

// PowerShell can move the folder with no cd word: a script, function or alias run by name, a call operator, a command lookup, a wildcard command word.
// A script (.ps1, .psm1, .bat, .cmd) that ends a statement. Its name may be a path, quoted.
const PS_SCRIPT_END = /\.(?:ps1|psm1|bat|cmd)["']?\s*(?:[;|&)\r\n]|$)/i;
// A command word that is a path to a script, with arguments: C:\tools\go.ps1 -Verbose.
const PS_SCRIPT_PATH = /^["']?[^\s"']*[\\/][^\s"']*\.(?:ps1|psm1|bat|cmd)["']?$/i;
// Command lookup and indirect run: & (gcm Set-Loc*) X, icm { ... }, Invoke-Item go.ps1.
const PS_LOOKUP = /\b(?:gcm|get-command|icm|invoke-command|invoke-item)\b/i;
// The call operator `&` before a group, a variable or a quoted name. Bash `&` is a background job, so only PowerShell reads this.
const PS_CALL_OP = /&\s*[($"']/;
// The Invoke-Item alias, tested on the first word of a statement only.
const PS_INVOKE_ITEM_ALIAS = /^ii$/i;

function psMayMoveFolder(text: string): boolean {
  const plain = text.replace(/[`'"]/g, '');
  if (PS_SCRIPT_END.test(text) || PS_SCRIPT_END.test(plain) || PS_LOOKUP.test(text) || PS_LOOKUP.test(plain) || PS_CALL_OP.test(text)) return true;
  // The command word of each statement: a wildcard in it (Set-Loc*, S?t-Location) names a command at run time.
  return text.split(/[;|&\r\n(){}]/).some((piece) => {
    const first = piece.trim().split(/\s+/)[0] ?? '';
    // ii is the Invoke-Item alias: as the command word of a statement it may open a script. A file name or a word that holds "ii" is not one.
    return /[*?]/.test(first) || PS_SCRIPT_PATH.test(first) || PS_INVOKE_ITEM_ALIAS.test(first.replace(/[`'"]/g, ''));
  });
}

// Words that can take a local bin away before a later runner: package removals, file removals or moves, git clean.
// Read on the text and on the text without quotes and escapes (r''m, r\m). A false hit only means the checks run.
const MAY_REMOVE = /\b(?:uninstall|remove|unlink|prune|rm|rmdir|rimraf|del|erase|rd|ri|rni|mi|mv|move|ren|ln|Remove-Item|Move-Item|Rename-Item)\b|\bgit\s+clean\b|\s-delete\b|\b(?:npm|pnpm|yarn|bun)(?:\.cmd|\.exe|\.ps1)?\s+(?:un|r)\b|\b(?:npm|pnpm|yarn|bun)(?:\.cmd|\.exe|\.ps1)?\s+(?:ci|clean-install|ic|install-clean|isntall-clean|install-ci-test|cit|clean-install-test|sit)\b/i;
// A backslash and a newline join words (r\<LF>m runs rm): drop them first, then read with and without quotes and escapes (T9).
const mayRemove = (command: string): boolean => {
  const joined = command.replace(/\\\r?\n/g, '');
  return MAY_REMOVE.test(joined) || MAY_REMOVE.test(joined.replace(/["'\\`^]/g, ''));
};

// Set once by main() when the command may remove a file (npm ci empties node_modules too): then a local bin is not run on trust.
// It is still checked against the blocklist, but not for typosquats or age (T1): jest after rm -rf coverage is not a typosquat of next.
// CCV3_GUARD_REMOVAL_DISTRUST=0 turns this rule off without a rebuild (E3).
let localBinDistrusted = false;

/**
 * The folder the local-bin skip and the lockfile read may trust: the payload cwd, or null (every check runs)
 * when the text may move it. `tool` is the dialect the text is read in: PowerShell has extra rules (psMayMoveFolder).
 */
function localBinCwd(command: string, cwd: string | null, tool = 'Bash'): string | null {
  if (cwd === null || mayMoveFolder(command) || GLOBAL_MODE.test(command)) return null;
  return tool === 'PowerShell' && psMayMoveFolder(command) ? null : cwd;
}

/**
 * A segment needs a check when it names a package, a source or index the checks cannot read, or
 * is a lockfile install. A bare install (npm install, pip install -r file) does not, unless the
 * command sets a registry or index (`configured`): then it installs from that registry.
 * A segment no pattern parses, but that holds an install outside quotes, also needs one:
 * an unknown leader (nice -n 5, xargs, a full path) must not hide the install (F10).
 */
function needsCheck(segment: string, tool: string, configured = false): boolean {
  const a = analyzeInstall(segment);
  if (!a) return hiddenInstall(segment, tool);
  return configured || a.packages.length > 0 || a.unparsed.length > 0 || a.customIndex.length > 0 || a.ambiguous.length > 0 || Boolean(a.runnerInstall) || a.pattern.kind === 'lockfile';
}

// Manager words and the verbs that install with them. A runner (npx, uvx) installs with any word after it.
// Used only on segments no INSTALL_PATTERNS entry parses, so an unknown option before the verb
// (npm -w ws install x, npm --tag beta install x) still asks.
const ANY_WORD = /./;
const word = (alts: string) => new RegExp(`^${alts}$`);
const MANAGER_VERBS: [RegExp, RegExp][] = [
  [/^npm$/, new RegExp(`^(?:${NPM_INSTALL.slice(3, -1)}|${NPM_CI.slice(3, -1)}|${NPM_UPDATE.slice(3, -1)}|exec|exe|x|create|creat|crea|cre|cr|init|ini|innit|link|lin|ln)$`)],
  [/^pnpm$/, /^(?:add|install|i|dlx|create|update|up|upgrade)$/],
  [/^yarn$/, /^(?:add|dlx|create|up|upgrade)$/],
  [/^bun$/, /^(?:add|a|install|i|x|create|update)$/],
  [/^(?:pip\d*(?:\.\d+)?|pipx|pipenv)$/, word(PIP_VERBS)],
  // uv with an option the patterns do not know (uv --foo X run --with y) still asks. managerVerbs takes the first entry, so uv has one.
  [/^uv$/, /^(?:install|download|wheel|add|run|tool)$/],
  [/^(?:poetry|pdm)$/, /^add$/],
  [/^cargo$/, /^(?:add|install|binstall)$/],
  [/^brew$/, /^(?:install|reinstall|upgrade)$/],
  [/^go$/, /^(?:get|install)$/],
  [/^gem$/, /^install$/],
  [/^composer$/, /^require$/],
  [/^deno$/, /^(?:install|i|add)$/],
  [/^(?:npx|pnpx|bunx|uvx)$/, ANY_WORD],
];

/** The command name of a word: C:\nodejs\npm.cmd -> npm, .venv/bin/pip3 -> pip3. */
function commandName(word: string): string {
  return (word.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.(?:cmd|exe|ps1)$/, '');
}

/** The MANAGER_VERBS entry a word names. A backslash inside the word (pi\p, np\m) is dropped first. */
function managerVerbs(word: string): RegExp | undefined {
  const names = [commandName(word), commandName(word.replace(/\\/g, ''))];
  return MANAGER_VERBS.find(([manager]) => names.some((n) => manager.test(n)))?.[1];
}

/** A verb word, or one that hides its text: a backslash (i\nstall), a $variable or a substitution. */
function verbOrHidden(word: string, verbs: RegExp): boolean {
  return /^[$`]/.test(word) || verbs.test(word) || verbs.test(word.replace(/\\/g, ''));
}

// Every install verb of every manager: a $PM command word followed by one of them asks.
const ANY_VERB = new RegExp(`^(?:${MANAGER_VERBS.filter(([, v]) => v !== ANY_WORD).map(([, v]) => v.source.replace(/^\^|\$$/g, '')).join('|')})$`);

// A PowerShell launcher whose arguments name the command to start.
const START_PROCESS = /^(?:start-process|saps|start)$/i;

// Subcommands that run a script or a local file. Test the verbs first: npm exec is an install form.
const NOT_INSTALL = /^(?:test|t|tst|run|run-script|start|stop|restart|build|exec)$/;

/**
 * Some word names a manager, and an install verb follows it. A subcommand ends the scan: a word
 * that is not a flag and does not follow a flag (npm -w test install x: test is the -w value).
 * A NOT_INSTALL subcommand is not an install (npm test -- -t install). A bare -- after a
 * subcommand passes the rest to it (pnpm foo -- add). A -- before any subcommand only ends the
 * options, so npm -w ws -- install x still installs.
 */
function anyManagerInstall(words: string[]): boolean {
  // The scan from a manager word is a small state machine over the words after it (state: subcommandSeen). Starting a scan
  // from every manager word made a command of 40000 repeated "npm" words quadratic. So each verb set is solved once, from the
  // right: solved.get(verbs)[seen][j] is 1 when a scan that reaches word j in state `seen` finds an install. Same answers, linear time.
  const solved = new Map<RegExp, [Uint8Array, Uint8Array]>();
  const solve = (verbs: RegExp): [Uint8Array, Uint8Array] => {
    const cached = solved.get(verbs);
    if (cached) return cached;
    const n = words.length;
    const table: [Uint8Array, Uint8Array] = [new Uint8Array(n + 1), new Uint8Array(n + 1)];
    for (let j = n - 1; j >= 1; j--) {
      const v = words[j];
      if (verbs.test(v)) { table[0][j] = 1; table[1][j] = 1; continue; }
      const flagLike = v.startsWith('-') || words[j - 1].startsWith('-');
      const stops = !flagLike && NOT_INSTALL.test(v);
      for (const seen of [0, 1] as const) {
        if (v === '--' && seen === 1) table[seen][j] = 0;
        else if (flagLike) table[seen][j] = table[seen][j + 1];
        else table[seen][j] = stops ? 0 : table[1][j + 1];
      }
    }
    solved.set(verbs, table);
    return table;
  };
  return words.some((w, i) => {
    const verbs = managerVerbs(w);
    return verbs !== undefined && solve(verbs)[0][i + 1] === 1;
  });
}

function hiddenInstall(segment: string, tool: string): boolean {
  // $(...) and `...` bodies are checked as their own segments (installSegments recurses into them).
  const scan = stripQuotedStrings(segment, tool).replace(/\$\([^)]*\)?|`[^`]*`?/g, '');
  if (INSTALL_PATTERNS.some((p) => p.loose.test(scan))) return true;
  if (anyManagerInstall(tokenize(scan))) return true;
  return commandWordInstall(segment) || ecosystemInstall(segment) !== null;
}

// ---------------------------------------------------------------------------
// Ecosystems with no registry check: Chocolatey, winget, NuGet and dotnet, brew bundle, the PowerShell
// Gallery cmdlets, cargo-binstall. The guard reads only the npm and PyPI registries, so an install from
// one of these always asks (fail closed): it cannot say what the install fetches.
// Read from the raw words of a segment, no shell lexer: the same disguises as the other managers
// (path, .exe suffix, quotes or a backslash inside the name, a call operator, sudo and env prefixes).
// ---------------------------------------------------------------------------

type EcoName = Exclude<Ecosystem, null>;

interface EcoRule {
  ecosystem: EcoName;
  /** The command name: lower case, no folder, no .exe/.cmd/.ps1. */
  names: RegExp;
  /** true: the name counts only as the command word (or after a launcher), because the name is a common word or a cmdlet. */
  commandOnly: boolean;
  /** The words after the command name. */
  installs: (rest: Rest) => boolean;
  /** true: the rule is a persistent package-source change, not an install. The ask names a source, not packages. */
  source?: true;
}

/**
 * The words after an ecosystem command name: words[from..]. It is a view, not a copy: a copy at every name hit
 * made a command of 40000 repeated names quadratic. `has(re)` is words.slice(from).some(re) in O(1): the last
 * matching index of each regex is found once per segment. The regexes must not be global (no lastIndex state).
 */
interface Rest { words: string[]; from: number; has: (re: RegExp) => boolean }

// A word that may start a flag: -y, --source, /p:Prop (msbuild), /? (winget).
const isFlagWord = (w: string) => /^[-/]/.test(w);
// The first non-flag words, lower case, with a backslash inside removed (in\stall).
function positionals(rest: Rest, max: number): string[] {
  const out: string[] = [];
  for (let j = rest.from; j < rest.words.length; j++) {
    if (out.length >= max) break;
    const w = rest.words[j];
    if (!isFlagWord(w)) out.push(w.replace(/\\/g, '').toLowerCase());
  }
  return out;
}

/**
 * Some positional (the first 4) is an install verb, or hides its text ($VERB). A read-only verb before it
 * ends the scan: `choco list install` and `winget search install` look for a package named "install".
 */
function installVerbFirst(rest: Rest, verbs: RegExp, readOnly: RegExp): boolean {
  for (const w of positionals(rest, 4)) {
    if (/^[$`]/.test(w) || verbs.test(w)) return true;
    if (readOnly.test(w)) return false;
  }
  return false;
}

const CHOCO_VERBS = /^(?:install|upgrade|update|download|sync|synchronize)$/;
const CHOCO_READ_ONLY = /^(?:list|ls|search|find|info|help|outdated|config|source|feature|pin|apikey|setapikey|new|pack|push|uninstall|export|license|template|templates)$/;
const WINGET_VERBS = /^(?:install|add|upgrade|update|import|download|configure|repair)$/;
const WINGET_READ_ONLY = /^(?:list|ls|search|find|show|view|source|settings|setting|hash|validate|export|features|complete|uninstall|remove|rm|pin|test)$/;
const NUGET_VERBS = /^(?:install|update)$/;
const NUGET_READ_ONLY = /^(?:locals|sources|source|config|help|list|pack|push|delete|setapikey|spec|verify|sign|trusted-signers|client-certs|init|add)$/;
// nuget.exe restore, install: -Source and -ConfigFile name another feed.
const NUGET_SOURCE_FLAG = /^-(?:source|configfile|fallbacksource)(?:[=:].*)?$/i;
// dotnet restore, build, publish, pack: --source, -s, --add-source, --configfile (also -s:URL, --source=URL), and the msbuild properties.
const DOTNET_SOURCE_FLAG = /^(?:--source|-s|--add-source|--configfile|--config-file)(?:[=:].*)?$/i;
const DOTNET_SOURCE_PROP = /restoresources|restoreadditionalprojectsources|restoreconfigfile/i;
const DOTNET_INSTALL_FLAG = /^(?:--install|-i)(?:[=:].*)?$/i;
const DOTNET_RESTORING = /^(?:restore|build|publish|pack)$/;
// conda, mamba and micromamba install from conda channels, which the guard cannot read. Any of these verbs asks.
const CONDA_VERBS = /^(?:install|create|update|upgrade)$/;
const CONDA_READ_ONLY = /^(?:list|search|info|config|clean|remove|uninstall|activate|deactivate|init|run|package|doctor|notices|compare|export|repoquery|env-list)$/;
// brew bundle sub-commands that install nothing. A bare `brew bundle`, `install`, `add` and a --file option install.
const BREW_BUNDLE_READ_ONLY = /^(?:check|list|dump|cleanup|exec|env|sh|edit|remove)$/;

/** A positional `a` directly followed by a positional that matches `next`: dotnet new install. */
function pair(pos: string[], a: string, next: RegExp): boolean {
  return pos.some((w, i) => w === a && next.test(pos[i + 1] ?? ''));
}

// A persistent package-source change: it outlives the command, so every later install reads from the new source.
const SOURCE_VERBS = /^(?:add|update|remove|enable|disable)$/;
// choco source and winget source: one verb set for both tools (reset is winget only; a union is stricter, never looser).
const TOOL_SOURCE_VERBS = /^(?:add|update|remove|reset|enable|disable)$/;
const SOURCE_WORDS = /^(?:source|sources)$/;

/** nuget sources add|update|remove|enable|disable (the verb may follow flags and their values: nuget sources -ConfigFile c.config add). */
function nugetSourceChange(rest: Rest): boolean {
  const pos = positionals(rest, 6);
  const at = pos.findIndex((w) => SOURCE_WORDS.test(w));
  return at >= 0 && pos.slice(at + 1).some((w) => SOURCE_VERBS.test(w));
}

/** dotnet nuget add|update|remove|enable|disable source. */
function dotnetSourceChange(rest: Rest): boolean {
  const pos = positionals(rest, 8);
  const nuget = pos.indexOf('nuget');
  const verb = nuget < 0 ? -1 : pos.findIndex((w, i) => i > nuget && SOURCE_VERBS.test(w));
  return verb >= 0 && pos.slice(verb + 1).some((w) => SOURCE_WORDS.test(w));
}

/**
 * choco source and winget source: the first positional is "source", the second is a change verb or hides its text ($VERB).
 * list and export are reads and stay allowed. Only the second positional counts: `winget source list -n remove` reads the list.
 */
function toolSourceChange(rest: Rest): boolean {
  const [first, verb] = positionals(rest, 2);
  return SOURCE_WORDS.test(first ?? '') && (/^[$`]/.test(verb ?? '') || TOOL_SOURCE_VERBS.test(verb ?? ''));
}

function dotnetInstall(rest: Rest): boolean {
  const pos = positionals(rest, 8);
  const add = pos.indexOf('add');
  return pair(pos, 'new', /^(?:install|update)$/)
    || (pos.includes('new') && rest.has(DOTNET_INSTALL_FLAG))
    || pair(pos, 'workload', /^(?:install|update|restore)$/)
    || pair(pos, 'tool', /^(?:install|update|exec|run)$/)
    || pair(pos, 'package', /^add$/)
    || (add >= 0 && pos.indexOf('package', add + 1) >= 0)
    || (pos.some((w) => DOTNET_RESTORING.test(w)) && rest.has(DOTNET_SOURCE_FLAG))
    // test, run and msbuild restore too, and a RestoreSources property needs no verb gate (-s on test is a settings flag).
    || rest.has(DOTNET_SOURCE_PROP);
}

const ECO_RULES: EcoRule[] = [
  { ecosystem: 'cargo', names: /^cargo-binstall$/, commandOnly: false, installs: () => true },
  { ecosystem: 'chocolatey', names: /^choco$/, commandOnly: false, installs: (r) => installVerbFirst(r, CHOCO_VERBS, CHOCO_READ_ONLY) },
  { ecosystem: 'chocolatey', names: /^cinst$/, commandOnly: false, installs: () => true },
  // cup is a common English word: it counts only as a command.
  { ecosystem: 'chocolatey', names: /^cup$/, commandOnly: true, installs: () => true },
  { ecosystem: 'winget', names: /^winget$/, commandOnly: false, installs: (r) => installVerbFirst(r, WINGET_VERBS, WINGET_READ_ONLY) },
  {
    ecosystem: 'nuget',
    names: /^nuget$/,
    commandOnly: false,
    installs: (r) => installVerbFirst(r, NUGET_VERBS, NUGET_READ_ONLY)
      || (positionals(r, 4).includes('restore') && r.has(NUGET_SOURCE_FLAG)),
  },
  { ecosystem: 'nuget', names: /^dotnet$/, commandOnly: false, installs: dotnetInstall },
  // Source changes: not installs, but a later install reads from the new source and no check covers it. Read forms (nuget sources list) are not here.
  { ecosystem: 'nuget', names: /^nuget$/, commandOnly: false, installs: nugetSourceChange, source: true },
  { ecosystem: 'nuget', names: /^dotnet$/, commandOnly: false, installs: dotnetSourceChange, source: true },
  { ecosystem: 'chocolatey', names: /^choco$/, commandOnly: false, installs: toolSourceChange, source: true },
  { ecosystem: 'winget', names: /^winget$/, commandOnly: false, installs: toolSourceChange, source: true },
  // PowerShellGet and PSResourceGet: register, change or remove a repository. Get-* is not here.
  { ecosystem: 'powershell', names: /^(?:register|set|unregister)-(?:psrepository|packagesource|psresourcerepository)$/, commandOnly: false, installs: () => true, source: true },
  { ecosystem: 'conda', names: /^(?:conda|mamba|micromamba)$/, commandOnly: false, installs: (r) => installVerbFirst(r, CONDA_VERBS, CONDA_READ_ONLY) },
  { ecosystem: 'brew', names: /^brew$/, commandOnly: false, installs: (r) => { const [a, b] = positionals(r, 2); return a === 'bundle' && !BREW_BUNDLE_READ_ONLY.test(b ?? ''); } },
  // The cmdlets install, save or update a module, script or package. A block body counts ({ Install-Module x }).
  { ecosystem: 'winget', names: /^(?:install|update)-wingetpackage$/, commandOnly: false, installs: () => true },
  { ecosystem: 'powershell', names: /^(?:install-(?:module|script|package|psresource|packageprovider)|save-(?:module|script|package|psresource)|update-(?:module|script|psresource))$/, commandOnly: false, installs: () => true },
];

// A word after which the next word is a command: xargs, cmd /c, start, a block opener ({ ( &), then, do, else.
const LAUNCHER = /^(?:xargs|call|start|\/[ck]|cmd|cmd\.exe|[{(&]|then|do|else|elif|if|while|until|!)$/i;
// A word that looks a name up or prints it: `which choco`, `Get-Help Install-Module`, `echo cinst`. The next word is text, not a command.
const LOOKUP = /^(?:which|where|where\.exe|type|whereis|man|help|get-help|get-command|gcm|get-alias|echo|write-host|write-output|printf)$/i;

/**
 * The ecosystem a segment installs from, or null. Any word of the segment may be the command (a leader the
 * guard does not know, xargs, cmd /c, a PowerShell block), except after a lookup word and for the names marked commandOnly.
 */
function ecosystemInstall(segment: string): EcoName | null {
  return ecosystemRule(segment)?.ecosystem ?? null;
}

/** The ECO_RULES entry a segment matches (an install or a package-source change), or null. */
function ecosystemRule(segment: string): EcoRule | null {
  let words = tokenize(stripPrefixes(segment)).flatMap((w) => w.split(',')).filter(Boolean);
  if (words[0] === '&') words.shift();
  // Start-Process pwsh -ArgumentList "-c","Install-Module x" and iex "choco install x": a quoted argument holds the command.
  const spawns = START_PROCESS.test(words[0] ?? '') || /^(?:iex|invoke-expression)$/i.test(words[0] ?? '');
  if (spawns) words = words.flatMap((w) => w.split(/\s+/)).filter(Boolean);
  // The last index of each regex over all words, found once: rest.has(re) is then a comparison, not a scan of the rest.
  const last = new Map<RegExp, number>();
  const lastIndex = (re: RegExp) => {
    let at = last.get(re);
    if (at === undefined) {
      at = words.length - 1;
      while (at >= 0 && !re.test(words[at])) at--;
      last.set(re, at);
    }
    return at;
  };
  for (let i = 0; i < words.length; i++) {
    if (i > 0 && !spawns && LOOKUP.test(words[i - 1])) continue;
    // A block opener glued to the name: {Install-Module, (choco.
    const word = words[i].replace(/^[({]+(?=.)/, '');
    const names = [commandName(word), commandName(word.replace(/\\/g, ''))];
    const atCommand = i === 0 || spawns || LAUNCHER.test(words[i - 1]) || word !== words[i];
    const rule = ECO_RULES.find((r) => names.some((n) => r.names.test(n)) && (atCommand || !r.commandOnly) && r.installs({ words, from: i + 1, has: (re) => lastIndex(re) > i }));
    if (rule) return rule;
  }
  return null;
}

/**
 * F10 repair: the command word of the segment, read with its quotes removed (tokenize), names a
 * manager whose verb is an install verb or is hidden ("pip" install, pi\p install, npm $V, $PM install).
 * Only the command position counts, so `echo "npm install x"` and `git commit -m "..."` stay allowed.
 * A Start-Process launcher counts when any of its arguments (comma lists split) is a manager and verb.
 */
function commandWordInstall(segment: string): boolean {
  const words = tokenize(stripPrefixes(segment)).flatMap((w) => w.split(',')).filter(Boolean);
  if (words[0] === '&') words.shift();
  if (words.length < 2) return false;
  if (START_PROCESS.test(words[0])) return anyManagerInstall(words);
  const next = words.slice(1).find((w) => !w.startsWith('-'));
  if (next === undefined) return false;
  if (/^[$`]/.test(words[0])) return ANY_VERB.test(next);
  const verbs = managerVerbs(words[0]);
  return verbs !== undefined && verbOrHidden(next, verbs);
}

/** A quoted word with no space or quote inside, as the command or verb: "pip" install, npm 'i' x. */
const QUOTED_WORD = /(^|\s)(["'])([^"'\s]+)\2(?=\s|$)/g;

/** The first install pattern a command matches, and the text after the matched prefix. */
function matchInstall(command: string): { pattern: InstallPattern; head: string; args: string } | null {
  const trimmed = stripPrefixes(command);
  // F10 repair: a quoted command or verb word runs the same as a bare one, so match that form too.
  // Removing the quotes of a one-word argument does not change how tokenize() reads it.
  const unquoted = stripPrefixes(command.replace(QUOTED_WORD, '$1$3'));
  for (const text of trimmed === unquoted ? [trimmed] : [trimmed, unquoted]) {
    for (const pattern of INSTALL_PATTERNS) {
      const m = text.match(pattern.regex);
      if (m) return { pattern, head: m[0], args: text.slice(m[0].length) };
    }
  }
  return null;
}

const NPM_EXEC_FLAGS: FlagTable = {
  ...FLAG_TABLES.node,
  pkg: new Set(['--package']),
  bare: new Set([...FLAG_TABLES.node.bare, '-p', '--parseable']),
};

/**
 * The values of the table's package flags before the first --. The value of any other flag that takes one is skipped:
 * npm exec --node-options "--package=x" cmd holds no --package flag (T3). npmStyle: npm does not know the flags of
 * NPM_UNKNOWN_FLAGS, so they take no value and the next word is read on its own.
 */
function packageFlagValues(words: string[], table: FlagTable, npmStyle: boolean): string[] {
  const values: string[] = [];
  for (let i = 0; i < words.length && words[i] !== '--'; i++) {
    if (!words[i].startsWith('-')) continue;
    const { name, inline } = splitFlag(words[i], table);
    if (table.pkg.has(name)) {
      const value = inline ?? words[i + 1];
      if (value !== undefined) values.push(value);
    } else if (inline === undefined && takesValue(table, name) && !(npmStyle && NPM_UNKNOWN_FLAGS.has(name))) {
      i++;
    }
  }
  return values;
}

// What a runner can run that installs: a manager or another runner, with or without a version.
const WRAPPED_NAME = /^(npm|pnpm|yarn|yarnpkg|bun|npx|pnpx|bunx|corepack)(?:@[^\s/]*)?$/;

// npm (npx, npm exec) does not know these flags (pnpm and yarn do): npm reads them as flags with no value, so the next word runs.
const NPM_UNKNOWN_FLAGS = new Set(['--dir', '--cwd', '--filter', '--modules-folder', '--network-concurrency']);
// Runner and manager words as whole words, with a folder, a Windows suffix or @version; more of them than any real command holds
// is not read, so it asks. Counted on the text with its quotes removed ("npm" exec is a runner word too).
const RUNNER_WORD = /(?:^|\s)(?:\S*[\\/])?(?:npm|npx|pnpm|pnpx|yarn|yarnpkg|bunx|bun|corepack)(?:\.(?:cmd|exe|ps1))?(?:@\S*)?(?=\s|$)/g;
const MAX_NESTED = 8;

/**
 * The manager command a runner segment runs (npx npm i x, pnpm dlx yarn add x, npm exec -- npm i x), or null.
 * The runner's own flags are read with its flag table, so --loglevel warn does not hide the command word.
 * The runner's own package is still checked by its segment.
 */
function wrappedManager(segment: string): string | null {
  const install = matchInstall(segment);
  if (install?.pattern.kind !== 'first' || install.pattern.ecosystem !== 'npm') return null;
  const table = install.pattern.npmExec ? NPM_EXEC_FLAGS : FLAG_TABLES[install.pattern.flags];
  const tokens = [...install.args.matchAll(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g)];
  for (let i = 0; i < tokens.length; i++) {
    const text = tokens[i][0].replace(/["']/g, '');
    if (text === '--') continue;
    if (text.startsWith('-')) {
      const { name, inline } = splitFlag(text, table);
      // npm does not know these: before a manager word they take no value, and npm runs that word.
      const next = tokens[i + 1]?.[0].replace(/["']/g, '') ?? '';
      if (inline === undefined && takesValue(table, name) && !(NPM_UNKNOWN_FLAGS.has(name) && WRAPPED_NAME.test(next))) i++;
      continue;
    }
    const manager = text.match(WRAPPED_NAME)?.[1];
    if (!manager) return null;
    const rest = install.args.slice((tokens[i].index ?? 0) + tokens[i][0].length).replace(/^\s+--(?=\s|$)/, '');
    // The command was split at its operators before, so one left here sat inside quotes ("zz@1||2"). Read again unquoted, it would
    // split again and hide a package: that text is not unwrapped, and the runner scan asks for it (E2).
    if (/[|&;<>]/.test(rest)) return null;
    return `${manager === 'yarnpkg' ? 'yarn' : manager}${rest}`;
  }
  return null;
}

interface InstallAnalysis {
  pattern: InstallPattern;
  /** Registry packages the checks can read, with the token each came from. */
  named: { raw: string; pkg: PackageInfo }[];
  packages: PackageInfo[];
  /** Tokens that name a source the checks cannot read: a URL, VCS, github:, user/repo, a tarball (F12). */
  unparsed: string[];
  /** Custom index flags and their values (F11). */
  customIndex: string[];
  /** Runner flags in no table, each followed by a word that may be its value (F11/F13 repair). */
  ambiguous: string[];
  /** npm --tag X: the dist-tag an unversioned package installs from (F15 repair). */
  tag?: string;
  /** A package runner whose text after the package holds an install the guard did not unwrap (E2): it asks. */
  runnerInstall?: boolean;
  /** The runner package that runs a local node_modules/.bin file, if that file exists (see hasLocalBin). */
  localBin?: PackageInfo;
}

const takesValue = (t: FlagTable, n: string) => t.value.has(n) || t.pkg.has(n) || t.source.has(n) || t.index.has(n) || t.extra.has(n);
/** An index flag, or npm's scoped form --@scope:registry=URL. */
const isIndexFlag = (t: FlagTable, n: string) => t.index.has(n) || /^--@[^:\s]+:registry$/.test(n);

/** Split `--flag=value` and a short flag with its value attached (`-iURL`). */
function splitFlag(token: string, table: FlagTable): { name: string; inline?: string } {
  const eq = token.indexOf('=');
  if (token.startsWith('--') && eq > 2) return { name: token.slice(0, eq), inline: token.slice(eq + 1) };
  const short = token.slice(0, 2);
  if (/^-[A-Za-z]./.test(token) && takesValue(table, short)) return { name: short, inline: token.slice(2) };
  return { name: token };
}

/**
 * The package `npm init x` / `yarn create x` runs: create-x, @scope/create, @scope/create-x.
 * A non-registry spec (a path, user/repo) is returned as typed, so the classifier asks on it.
 */
function createPackage(token: string): string {
  if (NPM_NON_REGISTRY.test(token)) return token;
  const scoped = token.match(/^(@[^/@]+)(?:\/([^@]+))?(@.*)?$/);
  if (scoped) return `${scoped[1]}/create${scoped[2] ? `-${scoped[2]}` : ''}${scoped[3] ?? ''}`;
  return `create-${token}`;
}

// A VAR=value prefix that points the installer at another index or registry (F11, env form).
const INDEX_ENV = /(?:^|\s)(?:PIP_(?:EXTRA_)?INDEX_URL|PIP_FIND_LINKS|UV_(?:EXTRA_|DEFAULT_)?INDEX(?:_URL)?|UV_FIND_LINKS|npm_config_registry|YARN_NPM_REGISTRY_SERVER|YARN_REGISTRY|BUN_CONFIG_REGISTRY)=\S*/gi;

// Index, registry and config settings in any form or position of the whole command (F11 repair):
// export PIP_INDEX_URL=..., $env:PIP_INDEX_URL='...', npm config set registry, pip config set
// global.index-url, --@scope:registry=, --userconfig, NPM_CONFIG_USERCONFIG=, PIP_CONFIG_FILE=.
// Variables that point an installer at another index, registry or config file.
const INDEX_VARS = String.raw`(?:PIP_(?:EXTRA_)?INDEX_URL|PIP_FIND_LINKS|PIP_CONFIG_FILE|UV_(?:EXTRA_|DEFAULT_)?INDEX(?:_URL)?|UV_FIND_LINKS|UV_CONFIG_FILE|npm_config_(?:registry|userconfig|globalconfig)|YARN_NPM_REGISTRY_SERVER|YARN_REGISTRY|YARN_RC_FILENAME|BUN_CONFIG_REGISTRY)`;
// Config files that can set a registry or index.
const RC_FILE = String.raw`(?:\.npmrc|\.yarnrc(?:\.yml)?|bunfig\.toml|pip\.ini|pip\.conf)\b`;
// Settings that outlive the command (G2): a config set or an rc file write persists for every later install.
const PERSISTENT_CONFIG: RegExp[] = [
  /\b(?:(?:config|c)\s+set|npm\s+set|pnpm\s+set)\s+\S*(?:registry|userconfig|globalconfig|index|find-links)\S*/gi,
  // A write into an npm, yarn, bun or pip config file: echo registry=URL > .npmrc, tee -a .yarnrc.yml.
  new RegExp(String.raw`(?:>>?|\btee(?:\s+-a)?)\s*["']?\S*${RC_FILE}`, 'gi'),
  // The same through a PowerShell or copy command, up to 8 words before the file: Set-Content -Path '.npmrc', cp x .npmrc.
  new RegExp(String.raw`(?:^|[\s;&|({])(?:set-content|add-content|out-file|sc|ac|cp|copy|copy-item|cpi|mv|move|move-item|mi)(?:\s+[^\s;&|]+){0,8}?\s+["']?[^\s;&|"']*${RC_FILE}`, 'gi'),
  // A registry variable set through the Env: drive or .NET: Set-Item Env:npm_config_registry, SetEnvironmentVariable('npm_config_registry'.
  new RegExp(String.raw`(?:(?<!\$)\benv:[\\/]?|SetEnvironmentVariable\(\s*["'])${INDEX_VARS}\b`, 'gi'),
];
const INDEX_CONFIG: RegExp[] = [
  new RegExp(String.raw`\b${INDEX_VARS}\s*=`, 'gi'),
  ...PERSISTENT_CONFIG,
  /--(?:userconfig|globalconfig)\b/g,
  /--@[^\s=:]+:registry\b/g,
];

function indexConfigMarkers(command: string, patterns: RegExp[] = INDEX_CONFIG): string[] {
  return [...new Set(patterns.flatMap((re) => [...command.matchAll(re)].map((m) => m[0].replace(/\s*=$/, ''))))];
}

// A registry key in an npm, pnpm or yarn set command: registry, @scope:registry, npmRegistryServer, npmScopes.
const REGISTRY_KEY = /^(?:--?)?(?:@[^:\s]+:)?(?:registry|npmRegistryServer|npmScopes|registries)\b/i;

/** npm config set -g registry U, npm set a=b registry=U, yarn config set -H npmRegistryServer U: words in any order. */
function registrySet(segment: string): string[] {
  const words = tokenize(stripPrefixes(segment));
  const manager = commandName(words[0] ?? '');
  const key = words.find((w) => REGISTRY_KEY.test(w));
  return /^(?:npm|pnpm|yarn)$/.test(manager) && words.includes('set') && key ? [`${manager} set ${key.split("=")[0]}`] : [];
}

// G2 raw rule (round 4): the raw text, never parsed, with backslashes, quotes and backticks removed (reg\istry, r'e'gistry).
// A registry or index key word, or a package-manager or pip config file name, anywhere in the text.
// A hyphen after a letter or digit is inside a name (npm-registry-fetch); a flag dash (--registry) still counts.
const RAW_CONFIG_WORD = /(?<![a-z0-9]|[a-z0-9]-)(?:registry|registries|npmRegistryServer|npmScopes|(?:extra-)?index-url|trusted-host|find[-_]links|userconfig|globalconfig|UV_INDEX|UV_DEFAULT_INDEX|PIP_INDEX_URL|PIP_EXTRA_INDEX_URL|PIP_CONFIG_FILE|UV_CONFIG_FILE|npm_config_registry)|\.npmrc|\.yarnrc|bunfig\.toml|pip\.ini|pip\.conf|uv\.toml|\.pypirc/gi;
const RAW_MANAGER = /\b(?:npm|pnpm|yarn|bun|pip\d*|uv|poetry|pdm|conda)\b/i;
const RAW_SET_MANAGER = /\b(?:npm|pnpm)\b/i;

/**
 * Registry, index or config text in the command, read raw (G2). It makes a chained install, even a bare
 * one, ask. Fail closed: quoted text, a read (cat .npmrc) or any config command (npm config get) counts.
 * A segment with a package manager and the word config (or npm/pnpm with set) is a config write; a $ or
 * backtick key there (npm config set $K) is one too.
 */
function rawConfigMarkers(command: string): string[] {
  const text = command.replace(/[\\'"`]/g, '');
  const writes = text.split(/[;&|\r\n]/).filter((seg) =>
    // Whole shell words only: eslint-config-prettier, set-value and lodash.set are package names, not config writes.
    (RAW_MANAGER.test(seg) && /(?:^|\s)(?:config|c)(?=\s|$)/i.test(seg)) || (RAW_SET_MANAGER.test(seg) && /(?:^|\s)set(?=\s|$)/i.test(seg)));
  return [...new Set([...writes.map((seg) => seg.trim().slice(0, 80)), ...[...text.matchAll(RAW_CONFIG_WORD)].map((m) => m[0]), ...builtNameMarkers(command, text)])];
}

// G2 run-time-built names: the shell builds an rc file name or an env variable name, so the raw text never holds
// ".npmrc" or "npm_config_registry" (.np{m,}rc, .n${X}pmrc, npm_config_{reg,}istry, npm_config_reg$()istry).
// An expansion char: a brace, a variable, a glob or a backtick.
const EXPANSION = /[{$*?[`]/;
// An env-name prefix of a package manager, then name characters, then an expansion char inside the name.
const BUILT_ENV_NAME = /(?<![A-Za-z0-9_])(?:npm_config_|PIP_|UV_|YARN_|BUN_CONFIG_)[A-Za-z0-9_]*[{$*?[`]/i;

/**
 * (a) a word whose basename starts with a dot and holds an expansion char; (b) an env-name prefix with one
 * inside the name. Read from the raw text twice: once with quotes and backslashes removed (a backtick stays,
 * it is an expansion here) and once with the backticks removed as well. Fail closed: `ls .cache/*` is not
 * one (the glob is not in the dot word), `.eslintrc.{js,json}` is.
 */
function builtNameMarkers(command: string, stripped: string): string[] {
  const views = [command.replace(/[\\'"]/g, ''), stripped];
  const found: string[] = [];
  for (const view of views) {
    for (const token of view.split(/[\s;&|<>()]+/)) {
      const base = token.split(/[\\/]/).pop() ?? '';
      if (base.startsWith('.') && EXPANSION.test(base)) found.push(token.slice(0, 80));
    }
    const env = view.match(BUILT_ENV_NAME);
    if (env) found.push(env[0]);
  }
  return found;
}

/**
 * Persistent registry or index settings the command executes (config set, a write into an rc file),
 * read outside quoted text, so `git commit -m "npm config set registry"` is not one. Wrapper payloads count.
 */
function persistentConfigMarkers(command: string, tool: string, depth = 0): string[] {
  try {
    const { segments, substitutions } = parseExecutable(normalizeEscapes(executableView(command, tool), tool));
    const own = segments.flatMap((seg) => [...indexConfigMarkers(stripQuotedStrings(seg, tool), PERSISTENT_CONFIG), ...registrySet(seg)]);
    if (depth >= 3) return own;
    const nested = [...substitutions, ...wrapperPayloadsFromSegments(segments)];
    // A decoded -EncodedCommand payload is PowerShell text whatever the outer tool is: its backtick escapes (regi`stry) must be resolved as PowerShell.
    const decoded = segments.flatMap((s) => encodedCommands(s).payloads);
    return [
      ...own,
      ...nested.flatMap((text) => persistentConfigMarkers(text, tool, depth + 1)),
      ...decoded.flatMap((text) => persistentConfigMarkers(text, 'PowerShell', depth + 1)),
    ];
  } catch {
    return [...indexConfigMarkers(command, PERSISTENT_CONFIG), ...registrySet(command)];
  }
}

/** Read an install command: its pattern, registry packages, unreadable sources and custom indexes. */
function analyzeInstall(command: string): InstallAnalysis | null {
  const install = matchInstall(command);
  if (!install) return null;
  const { pattern } = install;
  const table = pattern.npmExec ? NPM_EXEC_FLAGS : FLAG_TABLES[pattern.flags];
  const out: InstallAnalysis = { pattern, named: [], packages: [], unparsed: [], customIndex: [], ambiguous: [] };
  const add = (raw: string) => {
    const t = classifyToken(raw, pattern);
    if (t.pkg) { out.named.push({ raw, pkg: t.pkg }); out.packages.push(t.pkg); }
    if (t.unparsed) out.unparsed.push(raw);
  };
  for (const m of command.matchAll(INDEX_ENV)) out.customIndex.push(m[0].trim());
  // An index option before the verb: npm --registry URL install x, pip --index-url=URL install x.
  const headWords = tokenize(install.head);
  headWords.forEach((word, i) => {
    const { name, inline } = splitFlag(word, table);
    if (isIndexFlag(table, name)) out.customIndex.push(`${name} ${inline ?? headWords[i + 1] ?? ''}`.trim());
  });
  const words = tokenize(install.args);
  const runner = pattern.kind === 'first' || pattern.kind === 'create';
  let pkgFlagSeen = false;
  let unknownFlag: string | undefined;
  // --package before the command word (npm, pnpm dlx), and for npm exec also anywhere before --.
  const execPackages = pattern.flags === 'node' && pattern.kind === 'first'
    ? packageFlagValues(pattern.npmExec ? [...headWords, ...words] : headWords, table, Boolean(pattern.preferLocal)) : [];
  if (execPackages.length > 0) {
    execPackages.forEach(add);
    pkgFlagSeen = true;
  }
  if (runner && (install.args.replace(/["']/g, '').match(RUNNER_WORD)?.length ?? 0) > MAX_NESTED) out.ambiguous.push('nested package runners');
  // E2: text after a runner that holds an install the unwrap above could not read (npx cross-env X=1 npm i x, a flag that hid the
  // manager word) asks. The guard does not copy each manager's flag parser: it asks when the text holds an install.
  if (pattern.kind === 'first' && pattern.ecosystem === 'npm' && wrappedManager(command) === null
    && (hiddenInstall(install.args, 'Bash') || hiddenInstall(install.args, 'PowerShell'))) out.runnerInstall = true;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word.startsWith('-')) {
      const { name, inline } = splitFlag(word, table);
      const value = inline ?? (takesValue(table, name) && !(pattern.preferLocal && NPM_UNKNOWN_FLAGS.has(name)) ? words[++i] : undefined);
      unknownFlag = value === undefined && !table.bare.has(name) ? word : undefined;
      if (isIndexFlag(table, name)) out.customIndex.push(`${name} ${value ?? ''}`.trim());
      // npx -c / npm exec --call: npm runs the value as a shell command. The checks cannot read it.
      else if (pattern.flags === 'node' && (name === '-c' || name === '--call')) out.ambiguous.push(`${name} ${value ?? ''}`.trim());
      else if (table.pkg.has(name) && value !== undefined) { pkgFlagSeen = true; if (!execPackages.includes(value)) add(value); }
      else if (table.extra.has(name) && value !== undefined) add(value);
      else if (table.source.has(name) && value !== undefined && isRemoteSource(value)) out.unparsed.push(value);
      // F11 repair: a URL the flag tables did not place (pip -qiURL, --proxy URL, npm --reg=URL) asks.
      else if (`${word} ${value ?? ''}`.includes('://')) out.customIndex.push(`${word} ${value ?? ''}`.trim());
      if (name === '--tag' && value !== undefined) out.tag = value;
      continue;
    }
    if (pattern.kind === 'run') break;
    if (runner) {
      // A runner flag in no table may have taken this word as its value: the package is unknown.
      if (unknownFlag !== undefined) out.ambiguous.push(`${unknownFlag} ${word}`);
      // npx -p X cmd: cmd is a binary of X, not a package. npx X args: args belong to X.
      else if (!pkgFlagSeen) {
        const before = out.packages.length;
        add(pattern.kind === 'create' ? createPackage(word) : word);
        const pkg = out.packages[before];
        // Only a bare, unscoped name with no tag: npm looks for node_modules/.bin/<word> as typed,
        // so @scope/x never runs a local bin, and x@1.0 fetches that version.
        if (pattern.preferLocal && pkg && !pkg.version && !out.tag && !pkg.name.startsWith('@') && word === pkg.name) out.localBin = pkg;
      }
      break;
    }
    add(word);
  }
  return out;
}

/** A URL, VCS or network-share source: git+https://..., https://..., name @ https://..., \\host\share, //host/share. */
function isRemoteSource(token: string): boolean {
  return /:\/\/|^(?:git|hg|svn|bzr)\+|@|^(?:\\\\|\/\/)/i.test(token);
}

// An npm spec that is not a registry name: a protocol (github:, git+, file:, npm: alias, https:),
// a path, a tarball, or user/repo shorthand. Scoped names (@scope/name) are registry names.
// The unescaped dot in tar.gz is npm's own file rule (npm-package-arg isFilename): x.tar_gz is a local file too.
const NPM_NON_REGISTRY = /[:\\]|^[.~/]|\.(?:tgz|tar|tar.gz)$|^[^@][^/]*\//i;
const NPM_NAME = /^(?:@[\w.~-]+\/)?[\w.~-]+$/;

// A built or downloaded archive: no check can read what is inside it (F12 repair).
const ARCHIVE = /\.(?:whl|zip|tgz|tar|tar\.gz|tar\.bz2|tar\.xz)$/i;

/**
 * Read one argument token. `unparsed` marks a token the checks cannot verify (fail closed: ask).
 * A pip local folder (., .\pkg, ../src) is neither: it is the project on disk, not a registry
 * package. A pip archive file (x.whl, dist\x.tar.gz) is unparsed: it may be a fresh download.
 */
function classifyToken(token: string, pattern: InstallPattern): { pkg?: PackageInfo; unparsed?: boolean } {
  const { ecosystem } = pattern;
  if (ecosystem === 'npm') {
    // name@npm:target@spec installs target, so target is what the checks read.
    const alias = token.match(/^(?:@[\w.~-]+\/)?[\w.~-]+@npm:(.+)$/i);
    if (alias) return /@npm:/i.test(alias[1]) ? { unparsed: true } : classifyToken(alias[1], pattern);
    if (pattern.localPaths && !/^[\\/]{2}|\.(?:tgz|tar|tar.gz)$/i.test(token) && /^(?:\.{1,2}(?:[\\/]|$)|[\\/]|~[\\/]|[A-Za-z]:[\\/])/.test(token)) return {};
    if (NPM_NON_REGISTRY.test(token)) return { unparsed: true };
    const pkg = parsePackageToken(token, ecosystem);
    // F12 repair: the spec after the last @ can be a source too (@scope/name@user/repo, @scope/name@../dir).
    // ~1.2.0 and ~>1.2 are semver ranges, not a home path: npm reads ~/ as a path, so only a ~ before a digit is cut.
    const spec = pkg?.version?.replace(/^~>?(?=[\sv=xX*\d])/, '');
    if (spec && NPM_NON_REGISTRY.test(spec)) return { unparsed: true };
    return pkg && NPM_NAME.test(pkg.name) ? { pkg } : { unparsed: true };
  }
  if (ecosystem === 'pypi') {
    const spec = pipSpec(token);
    // uvx tool@1.0 / tool@latest: the runner form of a pin.
    const at = pattern.kind === 'first' ? spec.match(/^([A-Za-z0-9_.-]+)@([^:/@]+)$/) : null;
    if (at) return { pkg: { name: at[1], version: at[2] === 'latest' ? undefined : at[2] } };
    if (isRemoteSource(spec) || ARCHIVE.test(spec)) return { unparsed: true };
    // A local path is read from the part before the PEP 508 marker (pipSpec): a slash or backslash inside the marker
    // (python_version>\"3\", platform_release=='a/b') names no path. A path that also holds a version operator
    // (name==1.0/x, reqeus\ts==2.31) is no folder pip can use: ask, and never skip the checks.
    if (/^[.~/]|[\\/]/.test(spec)) return /[=<>!]/.test(spec) ? { unparsed: true } : {};
    const pkg = parsePackageToken(token, ecosystem);
    return pkg ? { pkg } : { unparsed: true };
  }
  // go run main.go and go run . are local; only module@version fetches code.
  if (pattern.remoteOnly && !token.includes('@')) return {};
  const pkg = parsePackageToken(token, ecosystem);
  return pkg ? { pkg } : { unparsed: true };
}

const BASH_OVERRIDE = /^[ \t]*(?:[A-Za-z_][A-Za-z0-9_]*=\S*[ \t]+)*SKIP_PACKAGE_GUARD=1(?=[ \t]|$)/;
// PowerShell sets the variable as its own first statement: $env:SKIP_PACKAGE_GUARD=1; npm install x
// Only the literal SKIP_PACKAGE_GUARD=1 text counts, as in the base guard: a quoted '1' or spaces
// around = were denied there, and this form must not loosen that.
const PS_OVERRIDE = /^\s*\$(?:env|Env|ENV):SKIP_PACKAGE_GUARD=1\s*(?:;|\r?\n)/;

/**
 * Check if the command has the SKIP_PACKAGE_GUARD=1 override (F08). It counts only as a leading
 * env assignment of the command (optionally among other VAR=value assignments), or as the
 * PowerShell `$env:SKIP_PACKAGE_GUARD=1;` first statement. Text in a comment or an echo does not count.
 */
export function checkOverride(command: string): boolean {
  return !overrideLockedRun && rawOverride(command);
}

// Card guard-skip-prefix-unattended: set once by main() for the one run this process serves. While it is true no typed
// override counts (checkOverride and the PowerShell first-statement form return false), so every install is checked.
let overrideLockedRun = false;

/** The typed override as the command text spells it, whatever the run is. checkOverride is this test with the lock applied. */
function rawOverride(command: string): boolean {
  return BASH_OVERRIDE.test(command) || PS_OVERRIDE.test(command);
}

/**
 * Check if a package+version is in the malicious packages blocklist.
 */
export function checkMaliciousPackage(
  name: string,
  version: string | undefined,
  ecosystem: Exclude<Ecosystem, null>
): MaliciousCheckResult {
  // Only pypi and npm have blocklist entries. Any other ecosystem must not fall back to the npm list.
  if (ecosystem !== 'pypi' && ecosystem !== 'npm') {
    return { blocked: false };
  }
  const ecosystemKey = ecosystem;

  const list = loadBlocklist();
  if ('unavailable' in list) return { blocked: false, unavailable: list.unavailable };
  const records = list[ecosystemKey].get(normalizeName(name, ecosystemKey));
  if (!records) return { blocked: false };
  // F15: compare versions in canonical form. A range or tag is not a pin, so it gets the warning.
  const pinned = canonicalVersion(version, ecosystemKey);
  // Two keys that normalise to one name keep the stricter verdict: blocked, then unavailable, then warning.
  const results = records.map((record) => checkRecord(record, name, pinned, ecosystemKey));
  const found = results.find((r) => r.blocked) ?? results.find((r) => r.unavailable) ?? results.find((r) => r.warning) ?? { blocked: false };
  // Every record of the name counts: a bad or a second record must not hide the listed versions of another.
  const pins = [...new Set(results.flatMap((r) => r.pins ?? []))];
  const pinReason = [...new Set(results.flatMap((r) => r.pinReason ?? []))].join('; ') || undefined;
  return !found.blocked && pins.length ? { ...found, pins, pinReason } : found;
}

const RECORD_FAULT = 'blocklist record for';

/** One record's verdict. A clear block signal (blocked_all true, or a listed version) wins over a malformed sibling field. */
function checkRecord(entry: unknown, name: string, version: string | undefined, ecosystem: 'pypi' | 'npm'): MaliciousCheckResult {
  const malformed = (why: string): MaliciousCheckResult => ({ blocked: false, unavailable: `${RECORD_FAULT} "${name}" is malformed: ${why}` });
  if (!isRegistry(entry)) return malformed('the record is not an object');
  const pins = Array.isArray(entry.blocked_versions) ? entry.blocked_versions.filter((v: unknown): v is string => typeof v === 'string') : [];
  // Only a string is a reason: an object with no usable toString threw in the deny text, and the crash allowed the install.
  const reason = typeof entry.reason === 'string' && entry.reason ? entry.reason : undefined;

  // blocked_all = true means ALL versions are blocked
  if (entry.blocked_all === true) return { blocked: true, reason: reason ?? `Package "${name}" is entirely blocked` };
  if (version && pins.some((v) => canonicalVersion(v, ecosystem) === version)) {
    return { blocked: true, reason: reason ?? `Version ${version} of "${name}" is known malicious` };
  }
  const problem = recordProblem(entry);
  if (problem) return malformed(problem);

  // No version specified but package has known-bad versions -> warn
  if (!version && pins.length > 0) {
    return { blocked: false, warning: `Package "${name}" has known malicious versions: ${pins.join(', ')}. Ensure you are installing a safe version.`, pins, pinReason: reason };
  }
  return { blocked: false };
}

/** PyPI names compare after PEP 503 normalisation (Foo.Bar == foo_bar == foo-bar); npm names in lower case. */
function normalizeName(name: string, ecosystem: 'pypi' | 'npm'): string {
  const lower = name.toLowerCase();
  return ecosystem === 'pypi' ? lower.replace(/[-_.]+/g, '-') : lower;
}

/**
 * The blocklist is read at the first pypi or npm check, not when the hook starts (hook-hotpath-cuts item 3): a start that
 * checks no install used to parse the whole list, which esbuild had bundled. The build copies the file beside the bundle
 * (scripts/copy-parser-assets.mjs). A read error, a parse error or a wrong shape never reads as "not listed": the result
 * is `unavailable` and main() asks.
 */
type Blocklist = { npm: Map<string, unknown[]>; pypi: Map<string, unknown[]> } | { unavailable: string };

let blocklistReader: (() => string) | null = null;
let blocklistCache: Blocklist | null = null;

/** Beside the bundle (dist/), then beside the source (src/shared/, for vitest). The first error is the one reported. */
function readBlocklistFile(): string {
  let first: unknown;
  for (const rel of ['./malicious-packages.json', './shared/malicious-packages.json']) {
    try {
      return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
    } catch (err) {
      first ??= err;
    }
  }
  throw first;
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 200);

function isRegistry(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Why one blocklist record cannot be trusted, or null when it can. A record has blocked_all (a boolean), blocked_versions (an array
 * of strings), or both; a record with neither is malformed. A bad record makes only its own package unavailable: one bad row must
 * not make every install ask.
 */
function recordProblem(entry: Record<string, any>): string | null {
  const { blocked_all: all, blocked_versions: versions } = entry;
  if (all === undefined && versions === undefined) return 'it has neither blocked_all nor blocked_versions';
  if (all !== undefined && typeof all !== 'boolean') return 'blocked_all is not a boolean';
  if (versions !== undefined && (!Array.isArray(versions) || versions.some((v) => typeof v !== 'string'))) {
    return 'blocked_versions is not an array of strings';
  }
  return null;
}

/**
 * The daily job's overlay (scheduled-blocklist-update.ps1): entries that main or the guard's own list file lacks, so a change
 * that waits for review or for a sync still protects this machine. CCV3_BLOCKLIST_OVERLAY names another file. It only adds blocks, so a missing or bad
 * file leaves the shipped list in force and never makes an install ask.
 */
function readOverlay(): Record<string, any> | null {
  const file = process.env.CCV3_BLOCKLIST_OVERLAY || join(homedir(), '.claude', 'state', 'blocklist', 'overlay.json');
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (isRegistry(parsed)) return parsed;
    console.error('[package-install-guard] blocklist overlay ignored: it is not an object');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`[package-install-guard] blocklist overlay ignored: ${errorText(err)}`);
  }
  return null;
}

/** One overlay record as a block and nothing else, or null. A bad record is logged; a clear block in it still counts. */
function overlayBlock(record: unknown, name: string): Record<string, unknown> | null {
  const problem = isRegistry(record) ? recordProblem(record) : 'the record is not an object';
  if (problem) console.error(`[package-install-guard] blocklist overlay record "${name}" is malformed: ${problem}`);
  if (!isRegistry(record)) return null;
  const all = record.blocked_all === true;
  const pins = Array.isArray(record.blocked_versions) ? record.blocked_versions.filter((v: unknown) => typeof v === 'string') : [];
  return all || pins.length ? { blocked_all: all, blocked_versions: pins, reason: record.reason } : null;
}

/** The blocklist keyed by normalised name, so a mixed-case key (jeIlyfish) still matches. */
function loadBlocklist(): Blocklist {
  if (blocklistCache) return blocklistCache;
  let text: string;
  try {
    text = (blocklistReader ?? readBlocklistFile)();
  } catch (err) {
    return (blocklistCache = { unavailable: `blocklist unreadable: ${errorText(err)}` });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return (blocklistCache = { unavailable: `blocklist parse error: ${errorText(err)}` });
  }
  if (!isRegistry(parsed) || !isRegistry(parsed.npm) || !isRegistry(parsed.pypi)) {
    return (blocklistCache = { unavailable: 'blocklist has the wrong shape (expected an object with npm and pypi)' });
  }
  const index = (registry: Record<string, any>, ecosystem: 'pypi' | 'npm') => {
    const byName = new Map<string, unknown[]>();
    for (const [key, record] of Object.entries(registry)) {
      const name = normalizeName(key, ecosystem);
      const same = byName.get(name);
      if (same) same.push(record);
      else byName.set(name, [record]);
    }
    return byName;
  };
  const lists = { npm: index(parsed.npm, 'npm'), pypi: index(parsed.pypi, 'pypi') };
  // Added after the shipped records, so the shipped reason wins when both block.
  const overlay = readOverlay();
  for (const ecosystem of ['npm', 'pypi'] as const) {
    const added = overlay?.[ecosystem];
    if (!isRegistry(added)) continue;
    for (const [key, record] of Object.entries(added)) {
      const block = overlayBlock(record, key);
      if (!block) continue;
      const name = normalizeName(key, ecosystem);
      lists[ecosystem].set(name, [...(lists[ecosystem].get(name) ?? []), block]);
    }
  }
  return (blocklistCache = lists);
}

/** Test seam: a reader that returns the blocklist text, or null for the real file. Clears the cache. */
export function resetBlocklistForTest(reader: (() => string) | null): void {
  blocklistReader = reader;
  blocklistCache = null;
}

/** PEP 440 "Normalization": every accepted spelling of epoch, release, pre, post, dev and local parts. */
const PEP440 = /^v?(\d+!)?(\d+(?:\.\d+)*)(?:[-_.]?(alpha|a|beta|b|preview|pre|c|rc)[-_.]?(\d+)?)?(?:-(\d+)|[-_.]?(post|rev|r)[-_.]?(\d+)?)?(?:[-_.]?(dev)[-_.]?(\d+)?)?(\+[a-z0-9]+(?:[-_.][a-z0-9]+)*)?$/;
const PRE_LETTER: Record<string, string> = { alpha: 'a', a: 'a', beta: 'b', b: 'b', preview: 'rc', pre: 'rc', c: 'rc', rc: 'rc' };
const noLeadingZeros = (n = '0'): string => n.replace(/^0+(?=\d)/, '');

/**
 * PEP 440 equality: the normal form of a version, with no trailing .0 release segments. 01.82.7.0 and v1.82.7 both
 * give 1.82.7; 1.0.0-post1 gives 1.post1. Text that is not a version comes back lower case, with no leading v.
 */
function pep440Key(v: string): string {
  const lower = v.trim().toLowerCase();
  const m = lower.match(PEP440);
  if (!m) return lower.replace(/^v/, '');
  const [, epoch, release, pre, preN, implicitPost, post, postN, dev, devN, local] = m;
  // Trailing zeros are popped one by one: a regex anchored at the end is quadratic on a long run of them.
  const segments = release.split('.').map((n) => noLeadingZeros(n));
  while (segments.length > 1 && segments[segments.length - 1] === '0') segments.pop();
  let key = segments.join('.');
  const epochNumber = noLeadingZeros(epoch?.slice(0, -1));
  if (epochNumber !== '0') key = `${epochNumber}!${key}`;
  if (pre) key += PRE_LETTER[pre] + noLeadingZeros(preN);
  if (implicitPost !== undefined || post) key += `.post${noLeadingZeros(implicitPost ?? postN)}`;
  if (dev) key += `.dev${noLeadingZeros(devN)}`;
  if (local) key += local.replace(/[-_]/g, '.');
  return key;
}

/** One strict semver version, the build part aside. A numeric part, of the prerelease too, has no leading zero. */
const NPM_ONE_VERSION = /^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?)(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * The exact version a spec pins, in the form the blocklist compares, or undefined for a range or tag.
 * npm: =1.4.1, v1.4.1 and 1.4.1+build all pin 1.4.1 (semver ignores build metadata).
 */
/** The release npm installs for a loosely spelled exact version; any other text is returned as typed. */
function npmCleanVersion(version: string | undefined): string | undefined {
  // [=v\s]* cannot overlap \d, so the match stays linear on a long run of zeros.
  const m = version?.trim().match(/^[=v\s]*(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!m) return version;
  const pre = m[4]?.split('.').map((part) => (/^\d+$/.test(part) ? String(Number(part)) : part)).join('.');
  return `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}${pre ? `-${pre}` : ''}`;
}

function canonicalVersion(version: string | undefined, ecosystem: 'pypi' | 'npm'): string | undefined {
  if (!version) return undefined;
  if (ecosystem === 'pypi') return pep440Key(version);
  // The whole text must be one version: a cut at the first + read "1.4.0+x || 1.4.1" as 1.4.0. A leading zero is not
  // read as another version (npm cleans 01.4.1 to 1.4.1), so it stays unpinned.
  // One = and a small v only, as npm reads them: it takes V1.2.5 as a tag name.
  const v = version.trim().replace(/^=/, '').replace(/^v/, '');
  return NPM_ONE_VERSION.exec(v)?.[1];
}

// ---------------------------------------------------------------------------
// OSV.dev real-time vulnerability check
// ---------------------------------------------------------------------------

// An exact npm version. checkLocal passes a pypi version to OSV only for an exact == or === pin.
const EXACT_SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

interface OsvResult {
  blocked: boolean;
  /** A CRITICAL advisory for an unknown version: ask (deny when unattended), do not hard-deny. */
  ask?: boolean;
  warning?: string;
  advisoryId?: string;
  /** The lookup hit its own time limit: nothing was learned. A fast network error stays fail-open and unmarked. */
  timedOut?: boolean;
}

export async function checkOsvAdvisory(
  name: string,
  version: string | undefined,
  ecosystem: Exclude<Ecosystem, null>
): Promise<OsvResult> {
  // Only check pypi and npm
  if (ecosystem !== 'pypi' && ecosystem !== 'npm') {
    return { blocked: false };
  }

  const osvEcosystem = ecosystem === 'pypi' ? 'PyPI' : 'npm';

  try {
    // G6b: an npm tag or range (latest, next, ^1.0.0) is not a version. Query every version, as with no version.
    const known = version !== undefined && (ecosystem === 'pypi' || EXACT_SEMVER.test(version));
    const vulns = await queryOsv(name, known ? version : undefined, osvEcosystem);
    if (vulns === null) return { blocked: false, timedOut: true };

    // Check for MAL- prefixed IDs (confirmed malware from OSSF)
    // No version: OSV lists the advisories of every version. Say so; the advisory may not apply to what installs.
    const scope = known ? '' : ' The version to install is unknown (no exact version in the command), so this advisory may not apply to it.';
    const malware = vulns.find((v: any) => v.id?.startsWith('MAL-'));
    if (malware) {
      return {
        blocked: true,
        advisoryId: malware.id,
        warning: `OSV.dev reports malware: ${malware.id}. ${malware.summary || malware.details?.slice(0, 200) || 'No details available'}.${scope}`,
      };
    }

    // Check for CRITICAL severity CVEs
    const critical = vulns.find((v: any) => {
      const severity = v.database_specific?.severity ||
        v.severity?.find((s: any) => s.type === 'CVSS_V3')?.score;
      if (typeof severity === 'string') return severity === 'CRITICAL';
      if (typeof severity === 'number') return severity >= 9.0;
      return false;
    });
    if (critical) {
      // Dave 11-04 (CodeRabbit #291): with no exact version the advisory may not apply, so ask; an exact version denies.
      return {
        blocked: known,
        ask: !known,
        advisoryId: critical.id,
        warning: `OSV.dev reports CRITICAL vulnerability: ${critical.id}. ${critical.summary || 'No summary'}.${scope}`,
      };
    }

    // Check for HIGH severity -- warn but allow
    const high = vulns.find((v: any) => {
      const severity = v.database_specific?.severity ||
        v.severity?.find((s: any) => s.type === 'CVSS_V3')?.score;
      if (typeof severity === 'string') return severity === 'HIGH';
      if (typeof severity === 'number') return severity >= 7.0 && severity < 9.0;
      return false;
    });
    if (high) {
      return {
        blocked: false,
        advisoryId: high.id,
        warning: `OSV.dev reports HIGH severity vulnerability: ${high.id}. ${high.summary || 'No summary'}.${scope}`,
      };
    }

    return { blocked: false };
  } catch {
    // Fail-open on network/API errors
    return { blocked: false };
  }
}

function queryOsv(
  name: string,
  version: string | undefined,
  ecosystem: string
): Promise<any[] | null> {
  return new Promise((resolve) => {
    const body: any = {
      package: { name, ecosystem },
    };
    if (version) {
      body.version = version;
    }

    const postData = JSON.stringify(body);
    const timer = setTimeout(() => resolve(null), 5000);

    const req = https.request(
      {
        hostname: 'api.osv.dev',
        path: '/v1/query',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(postData),
        },
        timeout: 5000,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk: Buffer) => { data += chunk.toString(); });
        res.on('end', () => {
          clearTimeout(timer);
          try {
            const json = JSON.parse(data);
            resolve(json.vulns || []);
          } catch {
            resolve([]);
          }
        });
      }
    );

    req.on('error', () => { clearTimeout(timer); resolve([]); });
    req.on('timeout', () => { req.destroy(); clearTimeout(timer); resolve(null); });
    req.write(postData);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// Registry age check (PyPI / npm)
// ---------------------------------------------------------------------------

interface AgeCheckResult {
  ageHours: number | null;
  blocked: boolean;
  warning?: string;
  error?: string;
  /** The registry answered HTTP 404: the package does not exist there. */
  notFound?: boolean;
  /** The lookup hit its own time limit: the age is unknown because nothing answered. */
  timedOut?: boolean;
}

export async function checkPackageAge(
  name: string,
  ecosystem: Exclude<Ecosystem, null>,
  requestedVersion?: string
): Promise<AgeCheckResult> {
  if (ecosystem !== 'pypi' && ecosystem !== 'npm') {
    return { ageHours: null, blocked: false };
  }

  try {
    const { date: publishDate, notFound, timedOut } = await fetchPublishDate(name, ecosystem, requestedVersion);
    if (timedOut) {
      return { ageHours: null, blocked: false, timedOut: true };
    }
    if (notFound) {
      return { ageHours: null, blocked: false, notFound: true };
    }
    if (!publishDate) {
      return { ageHours: null, blocked: false };
    }

    const ageMs = Date.now() - publishDate.getTime();
    const ageHours = ageMs / (1000 * 60 * 60);

    if (ageHours < 24) {
      return {
        ageHours,
        blocked: true,
        warning: `Package "${name}" was published less than 24 hours ago (${Math.round(ageHours)}h). This is suspicious for supply-chain attacks.`,
      };
    }

    if (ageHours < 168) { // 7 days
      const ageDays = Math.round(ageHours / 24);
      return {
        ageHours,
        blocked: false,
        warning: `Package "${name}" was published ${ageDays} day(s) ago. Proceed with caution.`,
      };
    }

    return { ageHours, blocked: false };
  } catch {
    // Fail-open for network issues
    return { ageHours: null, blocked: false, error: 'Registry check failed (network)' };
  }
}

/**
 * Pick the publish date to age-check from a registry document.
 *
 * If the command pinned an EXACT version that the registry knows, use that
 * version's date -- that is what will be installed. Otherwise (no version, or
 * a range like ^1.2.0 / >=1.0) fall back to the latest release, which is the
 * conservative choice because a range usually resolves to it.
 *
 * Before 2026-09-01 this always used latest, so `@types/node@24.13.3`
 * (8 weeks old) was blocked because 25.x had shipped an hour earlier.
 */
export function publishDateFromRegistryJson(
  json: unknown,
  ecosystem: 'pypi' | 'npm',
  requestedVersion?: string
): Date | null {
  const doc = json as Record<string, any> | null;
  if (!doc) return null;

  if (ecosystem === 'pypi') {
    // PEP 440 public versions, which npm's semver pattern rejects: 1.9.0rc1, 2.0, 1.0.post1,
    // 3.1.dev4. A rejected pin fell back to info.version, so a brand-new pre-release could be
    // aged by an older stable release's date and pass.
    const exact = requestedVersion && PEP440.test(requestedVersion.toLowerCase())
      ? requestedVersion.replace(/^v/i, '')
      : undefined;
    // PEP 440 treats trailing zero release segments as equal (1.8 == 1.8.0), but PyPI keys the
    // release dict by the published string. Match on the normalized form so a shortened pin
    // does not fall back to info.version and age-check the wrong release.
    const wanted = exact ? pep440Key(exact) : undefined;
    const releaseKey = exact
      ? (doc.releases?.[exact] ? exact : Object.keys(doc.releases ?? {}).find((k) => pep440Key(k) === wanted))
      : undefined;
    const version = releaseKey ?? doc.info?.version;
    // A release is several files uploaded separately, and pip may pick a wheel added long after
    // the sdist. Age-check the NEWEST upload, or a fresh wheel on an old release passes.
    let newest: Date | null = null;
    for (const file of doc.releases?.[version] ?? []) {
      const d = file?.upload_time_iso_8601 ? new Date(file.upload_time_iso_8601) : null;
      if (d && !Number.isNaN(d.getTime()) && (!newest || d > newest)) newest = d;
    }
    return newest;
  }

  // npm reads =1.2.4 and v1.2.4 as the pin 1.2.4.
  const pin = requestedVersion?.replace(/^=+/, '');
  const exact = pin && /^v?\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(pin)
    ? pin.replace(/^v/, '')
    : undefined;
  // F15: a tag pin (@next, @beta) installs that tag's version, so age that one, not latest.
  const tags = doc['dist-tags'] ?? {};
  const tagged = requestedVersion && Object.prototype.hasOwnProperty.call(tags, requestedVersion) ? tags[requestedVersion] : undefined;
  let version = exact && doc.time?.[exact] ? exact : tagged ?? tags.latest;
  // F15 repair: a range with a pre-release part (^2.0.0-next.0, >=2.0.0-0) can install a version
  // newer than latest. Without a semver resolver, age the newest version the registry lists.
  if (!exact && tagged === undefined && requestedVersion && /\d/.test(requestedVersion) && requestedVersion.includes('-')) {
    version = newestNpmVersion(doc.time) ?? version;
  }
  const timeEntry = doc.time?.[version];
  return timeEntry ? new Date(timeEntry) : null;
}

/** The version with the newest publish time in an npm `time` map (created and modified are not versions). */
function newestNpmVersion(time: Record<string, string> | undefined): string | undefined {
  let best: string | undefined;
  for (const [v, t] of Object.entries(time ?? {})) {
    if (v === 'created' || v === 'modified' || Number.isNaN(Date.parse(t))) continue;
    if (!best || Date.parse(t) > Date.parse(time![best])) best = v;
  }
  return best;
}

/** The publish date to age-check, and whether the registry answered HTTP 404 (no such package). */
interface PublishLookup {
  date: Date | null;
  notFound: boolean;
  timedOut?: boolean;
}

function fetchPublishDate(
  name: string,
  ecosystem: 'pypi' | 'npm',
  requestedVersion?: string
): Promise<PublishLookup> {
  return new Promise((resolve) => {
    const unknown: PublishLookup = { date: null, notFound: false };
    const url = ecosystem === 'pypi'
      ? `https://pypi.org/pypi/${encodeURIComponent(name)}/json`
      : `https://registry.npmjs.org/${encodeURIComponent(name)}`;

    const late: PublishLookup = { ...unknown, timedOut: true };
    const timer = setTimeout(() => {
      resolve(late);
    }, 5000);

    const req = https.get(url, { timeout: 5000 }, (res) => {
      let data = '';
      res.on('data', (chunk: Buffer) => { data += chunk.toString(); });
      res.on('end', () => {
        clearTimeout(timer);
        // Only a real HTTP 404 counts. Any other status, and a body that does not parse, stay fail-open.
        if (res.statusCode === 404) {
          resolve({ date: null, notFound: true });
          return;
        }
        try {
          resolve({ date: publishDateFromRegistryJson(JSON.parse(data), ecosystem, requestedVersion), notFound: false });
        } catch {
          resolve(unknown);
        }
      });
    });

    req.on('error', () => {
      clearTimeout(timer);
      resolve(unknown);
    });

    req.on('timeout', () => {
      req.destroy();
      clearTimeout(timer);
      resolve(late);
    });
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Strip env var prefixes like "FOO=bar BAZ=1 " from a command. */
function stripEnvPrefix(command: string): string {
  return command.replace(/^(\s*[A-Za-z_][A-Za-z0-9_]*=[^\s]*\s+)*/, '');
}

/** Simple tokenizer that respects quotes. */
function tokenize(command: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inQuote: string | null = null;

  for (const ch of command) {
    if (inQuote) {
      if (ch === inQuote) {
        inQuote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
    } else if (ch === ' ' || ch === '\t') {
      if (current) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }

  if (current) tokens.push(current);
  return tokens;
}

/**
 * Parse a single token into a PackageInfo.
 * Handles npm-style @scope/name@version and pip-style name==version.
 * Paths, URLs and other sources are sorted out first, in classifyToken.
 */
function parsePackageToken(
  token: string,
  ecosystem: Exclude<Ecosystem, null>
): PackageInfo | null {
  if (ecosystem === 'pypi') {
    // pip: name==version, name>=version, name~=version, name[extras]==version
    const match = pipSpec(token).match(/^([a-zA-Z0-9_.-]+)(?:\[.*?\])?(?:[=<>~!]+(.+))?$/);
    if (match) {
      return { name: match[1], version: match[2] || undefined };
    }
  } else if (ecosystem === 'npm') {
    // npm: @scope/name@version or name@version
    if (token.startsWith('@')) {
      // Scoped package: @scope/name or @scope/name@version
      const lastAt = token.lastIndexOf('@');
      if (lastAt > 0) {
        // Could be @scope/name@version
        const name = token.slice(0, lastAt);
        const version = token.slice(lastAt + 1);
        if (name.includes('/')) {
          return { name, version: version || undefined };
        }
      }
      // @scope/name without version
      return { name: token, version: undefined };
    } else {
      // Unscoped: name or name@version
      const atIdx = token.indexOf('@');
      if (atIdx > 0) {
        return { name: token.slice(0, atIdx), version: token.slice(atIdx + 1) || undefined };
      }
      return { name: token, version: undefined };
    }
  } else if (ecosystem === 'go') {
    // go get: github.com/user/repo@version
    const atIdx = token.indexOf('@');
    if (atIdx > 0) {
      return { name: token.slice(0, atIdx), version: token.slice(atIdx + 1) };
    }
    return { name: token, version: undefined };
  } else if (ecosystem === 'composer') {
    // composer: vendor/package:version or vendor/package
    const colonIdx = token.indexOf(':');
    if (colonIdx > 0) {
      return { name: token.slice(0, colonIdx), version: token.slice(colonIdx + 1) };
    }
    return { name: token, version: undefined };
  } else {
    // cargo, gem, etc.
    return { name: token, version: undefined };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Output helpers
// ---------------------------------------------------------------------------

function outputAllowWithAdvisory(advisory: string): void {
  const output = {
    hookSpecificOutput: {
      additionalContext: advisory,
    },
  };
  console.log(JSON.stringify(output));
}

function outputAllowOk(): void {
  outputContinue();
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function readStdin(): string {
  return readFileSync(0, 'utf-8');
}

const OVERRIDE_HINT = 'To override: prefix command with SKIP_PACKAGE_GUARD=1';
// main() swaps in the ignored-override note for a locked run: the hint would be wrong there.
let OVERRIDE = OVERRIDE_HINT;

interface InstallVerdict { deny?: string; asks: string[]; advisories: string[]; faults?: string[]; lookups?: Lookup[] }

/**
 * The reasons a segment must ask: the checks cannot vouch for what it installs (fail closed).
 * A deny from the package checks still wins over these.
 */
function asksFor(segment: string, install: InstallAnalysis | null, cwd: string | null, tool: string): string[] {
  if (!install) {
    // An ecosystem with no registry check: say which, in the same words as cargo, nuget and brew.
    if (encodedCommands(segment).bad) {
      return [`Encoded PowerShell command the guard cannot read: "${segment.slice(0, 200)}". It is not valid base64 of UTF-16 text, or it is empty, so no package check ran. Confirm it.`];
    }
    const rule = ecosystemRule(segment);
    if (rule?.source) return [`Non-registry source change: ${segment.slice(0, 200)}. It adds, changes, removes or disables a ${rule.ecosystem} package source that stays for later installs. No blocklist, OSV or age check will cover later installs from it.`];
    if (rule) return [`No blocklist, OSV or age check exists for ${rule.ecosystem} packages: ${segment.slice(0, 200)}.`];
    return [`Install command the guard cannot parse: "${segment.slice(0, 200)}". No package check ran. Run it as a plain install (no wrapper or leader) or confirm it.`];
  }
  const asks: string[] = [];
  const { pattern } = install;
  // Bash splits an unquoted $VAR into words: PY='npx y'; $PY -m pip install x runs npx. "$PY" is one word.
  // PowerShell does not split a variable (& $python), and a desktop-commander command is also read as Bash.
  const commandWord = stripPrefixes(segment).split(/\s/)[0];
  if (tool !== 'PowerShell' && commandWord.startsWith('$')) {
    asks.push(`The command word is an unquoted variable (${commandWord}). Bash splits its value into words, so it may run another program. Quote it ("$VAR") or confirm it.`);
  }
  if (pattern.kind === 'lockfile' && cwd === null) {
    asks.push('Lockfile install in a folder the guard cannot vouch for (a cd, a folder option or an expansion in the command). Nothing pinned to check.');
  } else if (pattern.kind === 'lockfile' && cwd !== null && !['package-lock.json', 'npm-shrinkwrap.json'].some((f) => existsSync(join(cwd, f)))) {
    asks.push(`Lockfile install with no package-lock.json in ${cwd}. Nothing pinned to check.`);
  }
  if (install.unparsed.length > 0) {
    asks.push(`Non-registry source: ${install.unparsed.join(', ')}. A URL, VCS, github:, user/repo, path or tarball install skips the blocklist, OSV and age checks.`);
  }
  if (install.customIndex.length > 0) {
    asks.push(`Custom package index: ${install.customIndex.join(', ')}. The checks read the public PyPI or npm registry, not this index.`);
  }
  if (install.runnerInstall) {
    asks.push('A package runner runs more text after its package, and that text holds an install the guard cannot read (npx tool npm install x). The package it installs is not checked. Run the install as its own command, or confirm.');
  }
  if (install.ambiguous.length > 0) {
    asks.push(`Runner flag the guard cannot read: ${install.ambiguous.join(', ')}. The flag may take the next word as its value, so the package that runs is not known.`);
  }
  if (pattern.ecosystem !== 'pypi' && pattern.ecosystem !== 'npm') {
    const names = install.packages.map((p) => p.name).join(', ') || segment.slice(0, 200);
    asks.push(`No blocklist, OSV or age check exists for ${pattern.ecosystem} packages: ${names}.`);
  }
  return asks;
}

const LOCAL_BIN_MAX_LEVELS = 10;

// ---------------------------------------------------------------------------
// rc files on disk (G2, disk half)
// ---------------------------------------------------------------------------

const RC_FILES = ['.npmrc', '.yarnrc.yml', 'bunfig.toml', 'pip.conf', 'pip.ini', 'uv.toml'];
// Where each tool keeps its USER config, relative to the home folder. The home folder also gets RC_FILES (fail closed).
const HOME_RC_FILES = ['.npmrc', '.yarnrc.yml', '.bunfig.toml', '.config/pip/pip.conf', '.pip/pip.conf', '.config/uv/uv.toml', 'AppData/Roaming/pip/pip.ini'];
const RC_MAX_BYTES = 64 * 1024;
// Hosts whose registry or index the checks read. Any other host in a registry key asks.
const RC_PUBLIC_HOSTS = new Set(['npmjs.org', 'registry.npmjs.org', 'registry.yarnpkg.com', 'pypi.org', 'files.pythonhosted.org']);
// The KEY decides, not a line that holds the word: `//registry.npmjs.org/:_authToken=` is an auth key.
// npm @scope:registry, yarn npmRegistryServer, pip and uv index-url, extra-index-url, find-links. uv.toml also lists an index as `url`.
const RC_KEY = /^(?:@[^\s=:'"]+:)?(?:registry|npmRegistryServer|index[-_]url|extra[-_]index[-_]url|find[-_]links)$/i;
const RC_LINE = /^\s*["']?([^\s=:"']+(?::[^\s=:"']+)?)["']?\s*[=:]\s*(.*)$/;
const URL_IN_VALUE = /[a-z][a-z0-9+.-]*:\/\/[^\s"',}]+/i;

/** The first 64 KB of a regular file as text, and whether the file is longer. A missing file, a folder or any read error gives null. */
function readRcFile(path: string): { text: string; truncated: boolean } | null {
  try {
    const st = statSync(path);
    if (!st.isFile()) return null;
    const fd = openSync(path, 'r');
    try {
      const buf = Buffer.alloc(RC_MAX_BYTES);
      return { text: buf.toString('utf8', 0, readSync(fd, buf, 0, RC_MAX_BYTES, 0)), truncated: st.size > RC_MAX_BYTES };
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** The host a registry value names, or null when it is not a URL (a path, ${VAR}, protocol-relative). */
function rcValueHost(value: string): string | null {
  const url = value.match(URL_IN_VALUE)?.[0] ?? value.trim().replace(/^["']|["']$/g, '');
  try { return new URL(url).hostname.toLowerCase(); } catch { return null; }
}

/** Registry-key settings in one rc file whose host is not a public registry: "path (key=host)". */
function rcFileSettings(file: string, text: string): string[] {
  const keyOk = (key: string) => RC_KEY.test(key) || (file.endsWith('uv.toml') && key.toLowerCase() === 'url');
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  const judge = (key: string, value: string) => {
    const host = rcValueHost(value);
    if (host === null || !RC_PUBLIC_HOSTS.has(host)) out.push(`${file} (${key}=${host ?? value.trim().slice(0, 60)})`);
  };
  lines.forEach((line, i) => {
    if (/^\s*[#;]/.test(line)) return;
    const m = line.match(RC_LINE);
    if (!m || !keyOk(m[1])) return;
    if (m[2].trim() !== '') judge(m[1], m[2]);
    // pip lists more values on the indented lines after the key, with or without a value on the key line:
    // extra-index-url = URL, then one URL per indented line. A comment or an indented `key = value` line (a TOML key) ends the list.
    for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]) && !/^\s*[#;]/.test(lines[j]) && !/^\s+[\w.-]+\s*=/.test(lines[j]); j++) judge(m[1], lines[j]);
  });
  return out;
}

// Whether the rc files can matter for a command. They change two things: the `configured` flag of installPlans (a bare
// install such as `npm ci` or `pip install -r f` becomes a plan) and the rc ask text. Both need an install, so both need
// a manager word or an ECO_RULES name. The gate is a SUPERSET of every word MANAGER_VERBS, INSTALL_PATTERNS and ECO_RULES
// read, plus the ways the guard sees through a disguised command word: a $variable, a substitution, a backtick, a brace,
// and a quote or backslash inside the word. When unsure it reads. A gate that misses a word makes the guard more
// permissive, so the long names match as substrings (no word boundary at all).
const RC_GATE_NAMES = /npm|pnpm|yarn|pip|poetry|pdm|conda|mamba|cargo|brew|composer|deno|dnx|dotnet|nuget|choco|cinst|winget|npx|bunx|uvx|python|(?:install|save|update)-/;
// Short names are common inside other words (go in google, uv in uvicorn, py in pytest): they need a non-letter on both sides.
const RC_GATE_SHORT = /(?<![a-z0-9])(?:go|gem|uv|py|bun|cup)(?![a-z])/;
// A registry or rc-file word, or a launcher: rawConfigMarkers has raw rules for them.
const RC_GATE_CONFIG = /registry|index-url|index_url|find-links|find_links|userconfig|globalconfig|npm_config|\.npmrc|\.yarnrc|bunfig|pip\.(?:ini|conf)|uv\.toml|iex|invoke-expression|start-process|saps/;
// Text the guard resolves at run time: a variable, a substitution, a backtick escape, a brace list.
const RC_GATE_HIDDEN = /[$`{]/;
// A pwsh -EncodedCommand flag (-e, -ec, -enc, ... -EncodedCommand): the decoded text may hold an install the raw text does not show.
const RC_GATE_ENCODED = /[-/]e(?:c|n(?:c(?:o(?:d(?:e(?:d(?:c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?)?)?)?)?)?)?)?(?=[\s:=]|$)/;

/** false only when no segment of the command can be an install: then no rc file can change the verdict. */
export function mayInstall(command: string): boolean {
  if (RC_GATE_HIDDEN.test(command)) return true;
  // A backslash before a newline joins words (n\<LF>pm). Quotes, carets and backslashes inside a word are dropped (n"p"m, n^pm, pi\p).
  // A path keeps its backslash in one copy (C:\tools\go.exe), so the short names still see a separator.
  const joined = command.toLowerCase().replace(/\\\r?\n/g, '');
  const plain = joined.replace(/[\\'"^]/g, '');
  const unquoted = joined.replace(/['"^]/g, '');
  return [plain, unquoted].some((text) => RC_GATE_NAMES.test(text) || RC_GATE_SHORT.test(text) || RC_GATE_CONFIG.test(text) || RC_GATE_ENCODED.test(text));
}

/**
 * Registry or index settings that point away from the public registries, read from the rc files an install reads:
 * the cwd, up to 10 folders above it, the home folder (CCV3_GUARD_RC_HOME overrides it, for tests) and %APPDATA%.
 * Read errors are ignored. A null cwd is not read by the caller.
 */
function rcFileMarkers(cwd: string): string[] {
  const dirs = new Set<string>();
  let dir = resolve(cwd);
  for (let level = 0; level < LOCAL_BIN_MAX_LEVELS; level++) {
    dirs.add(dir);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const paths = new Set<string>();
  for (const d of dirs) for (const name of RC_FILES) paths.add(join(d, name));
  try {
    const home = resolve(process.env.CCV3_GUARD_RC_HOME || homedir());
    for (const name of [...RC_FILES, ...HOME_RC_FILES]) paths.add(join(home, name));
  } catch { /* no home folder: skip it */ }
  // pip on Windows: %APPDATA%\pip\pip.ini
  if (process.env.APPDATA) paths.add(join(resolve(process.env.APPDATA), 'pip', 'pip.ini'));
  const out: string[] = [];
  for (const path of paths) {
    const rc = readRcFile(path);
    if (rc === null) continue;
    out.push(...rcFileSettings(path, rc.text));
    // A file longer than the cap is not fully read: the rest may hold a registry key. Parse doubt asks.
    if (rc.truncated) out.push(`${path} (larger than ${RC_MAX_BYTES} bytes, not fully read)`);
  }
  return [...new Set(out)];
}

/**
 * A node_modules/.bin/<name> file (a symlink to a file counts) in cwd or an ancestor, up to 10 levels.
 * npm 11.12.1 (libnpmexec localFileExists) starts at the local prefix and walks up to the root:
 * the first folder with that file wins, and then npx runs it and fetches nothing.
 * So a bin in a parent node_modules counts, even when a nearer folder has package.json.
 * An ANCESTOR node_modules counts only when it holds .package-lock.json, the hidden lockfile npm writes
 * into a node_modules it installed. Any earlier command can plant a bare bin file in a workspace root.
 * The guard stops at 10 levels. A bin higher up reads as not found, so the checks still run.
 */
function hasLocalBin(name: string, cwd: string): boolean {
  let dir = resolve(cwd);
  for (let level = 0; level < LOCAL_BIN_MAX_LEVELS; level++) {
    // npm (libnpmexec) runs only a file with the exact name. A folder, or a lone .cmd or .ps1, is not one.
    try {
      if (statSync(join(dir, 'node_modules', '.bin', name)).isFile()
        && (level === 0 || statSync(join(dir, 'node_modules', '.package-lock.json')).isFile())) return true;
    } catch { /* no bin here, or no marker above cwd: check the parent */ }
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
  return false;
}

const BLOCKLIST_UNAVAILABLE = 'The malicious-package blocklist could not be read';

/** The one blocklist ask for a command: it names every fault, and the fix for a bad record is its source row. */
function blocklistAsk(faults: string[]): string {
  const remedy = faults.some((f) => f.startsWith(RECORD_FAULT))
    ? 'Confirm, or correct the named record in .claude/hooks/src/shared/malicious-packages.json, run npm run build in ~/continuous-claude/.claude/hooks (never in ~/.claude/hooks), then sync.'
    : 'Confirm, or restore dist/malicious-packages.json: run npm run build in ~/continuous-claude/.claude/hooks (never in ~/.claude/hooks), then sync.';
  return `${BLOCKLIST_UNAVAILABLE} (${faults.join('; ')}). The guard cannot tell whether this install is listed as malicious. ${remedy}`;
}

/**
 * The checks that read only local lists, for one package. A throw here must not reach main().catch, which allows:
 * it makes this package unavailable instead. `checks` is the test seam.
 */
export function localCheck(
  name: string,
  version: string | undefined,
  ecosystem: 'pypi' | 'npm',
  checks: { typo?: typeof checkTyposquat; malicious?: typeof checkMaliciousPackage } = {}
): { deny?: string; warning?: string; unavailable?: string; pins?: string[]; pinReason?: string } {
  try {
    const typo = (checks.typo ?? checkTyposquat)(name, ecosystem);
    if (typo.isTyposquat) {
      return { deny: `PACKAGE SECURITY: Suspected typosquat. "${name}" looks like "${typo.similarTo}". ${typo.reason}. Package: ${name}. ${OVERRIDE}` };
    }
    const mal = (checks.malicious ?? checkMaliciousPackage)(name, version, ecosystem);
    if (mal.blocked) {
      return { deny: `PACKAGE SECURITY: Known malicious package/version. ${mal.reason}. Package: ${name}${version ? '@' + version : ''}. ${OVERRIDE}` };
    }
    return { warning: mal.warning, unavailable: mal.unavailable, pins: mal.pins, pinReason: mal.pinReason };
  } catch (err) {
    return { unavailable: `local check failed for "${name}": ${errorText(err)}` };
  }
}

/** One package's network checks (OSV, then registry age). */
interface Lookup {
  name: string;
  ecosystem: 'pypi' | 'npm';
  /** name or name@version, as the messages print it. */
  shown: string;
  osvVersion?: string;
  ageVersion?: string;
}

/** Filled as each of the two calls ends, so a lookup the deadline cuts keeps what it already learned. */
interface LookupResult { deny?: string; osvAsk?: string; osvNote?: string; ageAsk?: string; ageNote?: string; unchecked: boolean }

/** A typosquat check that finds nothing: a local bin that a removal may have taken away is read against the blocklist only (T1). */
const NO_TYPOSQUAT = (() => ({ isTyposquat: false })) as unknown as typeof checkTyposquat;

/** The checks of one segment that need no network (typosquat, blocklist, pin). A deny here costs no request. */
function checkLocal(segment: string, cwd: string | null, tool: string): InstallVerdict {
  const install = analyzeInstall(segment);
  const asks = asksFor(segment, install, cwd, tool);
  const advisories: string[] = [];
  const ecosystem = install?.pattern.ecosystem;
  if (ecosystem !== 'pypi' && ecosystem !== 'npm') return { asks, advisories };
  // A runner that finds node_modules/.bin/<name> runs that file: nothing is fetched, so nothing to check.
  // cwd comes from localBinCwd; null (not known) never skips.
  // A trailing @ (npx name@) asks for name@*, which npx fetches even when the bin exists.
  const trailingAt = /\S@(?=\s|$)/.test(segment);
  // A local bin that a removal may have taken away is still read against the blocklist, never for typosquats or age (T1).
  const binRuns = (p: PackageInfo): boolean => p === install!.localBin && cwd !== null && !trailingAt && hasLocalBin(p.name, cwd);
  const packages = install!.packages.filter((p) => !binRuns(p) || localBinDistrusted);

  const faults: string[] = [];
  const lookups: Lookup[] = [];
  // npm names that list bad versions and are asked for by a bare name, a tag or a range.
  const unpinnedListed: { name: string; pins: string[]; reason?: string }[] = [];
  for (const pkg of packages) {
    // A pypi version is exact only with == or ===: x>=1.0 may install any later version.
    const raw = install!.named.find((n) => n.pkg === pkg)?.raw ?? '';
    const exact = ecosystem !== 'pypi' || EXACT_PIN.test(pipSpec(raw));
    const fromBin = binRuns(pkg);
    let local = localCheck(pkg.name, pkg.version, ecosystem, fromBin ? { typo: NO_TYPOSQUAT } : {});
    // PyPI only (npm is always `exact` here): a range that names no listed version still gets the listed versions as a
    // warning, like a bare name. An npm range reads as unpinned in canonicalVersion and is denied below.
    if (!local.deny && !exact) local = localCheck(pkg.name, undefined, ecosystem);
    if (local.deny) return { asks, advisories, deny: local.deny };
    if (local.warning) advisories.push(local.warning);
    // A bare name, a tag or a range may resolve to a listed version, and the OSV and age checks fail open. npm only: an
    // unpinned pip install is denied below.
    if (ecosystem === 'npm' && local.pins) unpinnedListed.push({ name: pkg.name, pins: local.pins, reason: local.pinReason });
    // The list or a record could not be read: main() asks once for the command and names every fault.
    if (local.unavailable) faults.push(local.unavailable);
    // The local bin reads no registry: no OSV or age lookup (T1).
    if (fromBin) continue;
    lookups.push({
      name: pkg.name,
      ecosystem,
      // A range is named as typed: litellm@1.0 would read as a pin.
      shown: exact ? `${pkg.name}${pkg.version ? '@' + pkg.version : ''}` : pipSpec(raw),
      // npm: =1.2.5 and v1.2.5 are asked about as 1.2.5, or OSV answers for every version of the name.
      osvVersion: !exact ? undefined : ecosystem === 'npm' ? canonicalVersion(pkg.version, ecosystem) : pkg.version,
      // F15 repair: npm install --tag next x installs the next tag, so age that one.
      // npm installs 1.2.5 for 1.2.5+x and 01.2.5, so that is the release to age.
      ageVersion: (ecosystem === 'npm' ? npmCleanVersion(pkg.version) : pkg.version) ?? install!.tag,
    });
  }

  if (unpinnedListed.length > 0) {
    const listed = unpinnedListed.map((p) => `${p.name} (${p.pins.join(', ')})${p.reason ? `: ${p.reason}` : ''}`).join('; ');
    const first = unpinnedListed[0].name;
    return { asks, advisories, deny: `PACKAGE SECURITY: Known malicious versions of ${listed}. A bare name, a tag or a range may install one. Check the package first. Pin an exact version that is not listed: install --save-exact ${first}@<version>. ${OVERRIDE}` };
  }

  const unpinned = unpinnedPipPackages(segment);
  if (unpinned.length > 0) {
    return { asks, advisories, deny: `PACKAGE SECURITY: Unpinned pip install. Every pip install needs an exact == pin. Unpinned: ${unpinned.join(', ')}. Pin each one, for example ${unpinned[0]}==<version>, with a version at least 7 days old on PyPI.` };
  }
  return { asks, advisories, faults, lookups };
}

/** OSV and the registry age of one package, side by side: one after the other, two slow answers spend the whole budget. */
async function runLookup(lookup: Lookup, into: LookupResult, denied: () => void): Promise<void> {
  const osv = checkOsvAdvisory(lookup.name, lookup.osvVersion, lookup.ecosystem).then((r) => {
    if (r.blocked) {
      into.deny = `PACKAGE SECURITY: ${r.warning} Advisory: ${r.advisoryId}. Package: ${lookup.shown}. ${OVERRIDE}`;
      denied();
    } else if (r.ask) into.osvAsk = `${r.warning} Advisory: ${r.advisoryId}. Package: ${lookup.shown}. Pin an exact version to check it, or confirm.`;
    else if (r.warning) into.osvNote = `OSV ADVISORY: ${r.warning}`;
    return r.timedOut;
  });
  const age = checkPackageAge(lookup.name, lookup.ecosystem, lookup.ageVersion).then((r) => {
    if (r.blocked) {
      into.deny ??= `PACKAGE SECURITY: ${r.warning} Package: ${lookup.name}. ${OVERRIDE}`;
      denied();
    } else if (r.warning) into.ageNote = `PACKAGE ADVISORY: ${r.warning}`;
    if (r.notFound) into.ageAsk = `Package "${lookup.name}" was not found on the registry (404). Check the name or confirm.`;
    return r.timedOut;
  });
  const [osvLate, ageLate] = await Promise.all([osv, age]);
  into.unchecked = Boolean(osvLate || ageLate);
}

/** Run the lookups, a few at a time, until all end, one denies, or the budget ends. A missing result is not checked. */
async function runLookups(lookups: Lookup[], budgetMs: number): Promise<LookupResult[]> {
  const results: LookupResult[] = lookups.map(() => ({ unchecked: true }));
  if (lookups.length === 0 || budgetMs <= 0) return results;
  let next = 0;
  let stopped = false;
  let denied!: () => void;
  const firstDeny = new Promise<void>((resolve) => {
    denied = () => { stopped = true; resolve(); };
  });
  const worker = async (): Promise<void> => {
    while (!stopped && next < lookups.length) {
      const i = next++;
      try {
        await runLookup(lookups[i], results[i], denied);
      } catch (err) {
        logGuardError('package-install-guard', err);
      }
    }
  };
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, budgetMs); });
  const workers = Array.from({ length: Math.min(LOOKUP_CONCURRENCY, lookups.length) }, worker);
  await Promise.race([Promise.all(workers), firstDeny, deadline]);
  stopped = true;
  clearTimeout(timer);
  return results;
}

async function main() {
  let input: PreToolUseInput;
  try {
    input = JSON.parse(readStdin());
  } catch (err) {
    logGuardError('package-install-guard', err);
    outputContinue();
    return;
  }

  // Bash, PowerShell and the shell-running MCP tools (F07) all run installs. The list lives in
  // shared/shell-tools.ts. The settings.json matchers must name the same tools (two gates).
  const shell = readShellCommand(input);
  if (shell.kind === 'not-shell') {
    outputContinue();
    return;
  }
  if (shell.kind === 'unreadable') {
    // Fail closed: an unreadable shell command is always denied (never downgraded to ask).
    const reason = `PACKAGE SECURITY: Unreadable command text. ${shell.tool} has no string field "${shell.field}", so the install check cannot run.`;
    logGuardDecision('package-install-guard', input, 'deny', 'unreadable command text', { command: shell.tool });
    outputDeny(reason);
    return;
  }

  const command = shell.text;
  if (!command) {
    outputContinue();
    return;
  }

  // A typed SKIP_PACKAGE_GUARD override is ignored where no person answers for it (unattended, bypass, headless).
  overrideLockedRun = overrideLocked(input);
  localBinDistrusted = process.env.CCV3_GUARD_REMOVAL_DISTRUST !== '0' && mayRemove(command);
  if (overrideLockedRun) OVERRIDE = OVERRIDE_IGNORED_NOTE;

  // Fast path: no segment installs a package -> passthrough immediately.
  // A desktop-commander shell is chosen at run time, so its text is read as Bash and PowerShell.
  // A desktop-commander shell keeps its own folder, not the session folder: the local-bin skip and the lockfile read cannot use it.
  const payloadCwd = mayRunUnderCmd(shell.tool) ? null : typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  // An rc file on disk (the cwd, its ancestors, the home folder) that points at another registry makes every install a configured one.
  // Read only when the text can hold an install (mayInstall): up to 20 file reads on a command that installs nothing add nothing.
  const rcMarkers = payloadCwd === null || !mayInstall(command) ? [] : rcFileMarkers(payloadCwd);
  const plans = shell.dialects.flatMap((dialect) =>
    installPlans(command, dialect, localBinCwd(stripFdRedirects(command, dialect), payloadCwd, dialect), 0, rcMarkers.length > 0 ? true : undefined));
  // Desktop Commander may run the text with cmd.exe. cmd.exe treats a single quote as a plain character, so
  // echo 'x & <install> & rem ' runs the install. Add one more reading with every quote mark removed.
  // The extra reading keeps only an install that no first reading found, so it can only add a verdict.
  if (mayRunUnderCmd(shell.tool) && /['"]/.test(command)) {
    const flat = (s: string) => s.replace(/['"]/g, '').replace(/\s+/g, ' ').trim();
    const key = (p: { segment: string; cwd: string | null }) => `${flat(p.segment)}\u0000${p.cwd ?? ''}`;
    const known = new Set(plans.map(key));
    const unquoted = command.replace(/['"]/g, ' ');
    for (const dialect of shell.dialects) {
      for (const plan of installPlans(unquoted, dialect, localBinCwd(stripFdRedirects(unquoted, dialect), payloadCwd, dialect), 0, rcMarkers.length > 0 ? true : undefined)) {
        if (!known.has(key(plan))) plans.push(plan);
      }
    }
  }
  const installs = plans.filter((p, i) => plans.findIndex((q) => q.segment === p.segment && q.cwd === p.cwd) === i);
  // F08: the override applies to the segment it prefixes, as a shell env assignment does.
  // A PowerShell `$env:SKIP_PACKAGE_GUARD=1;` first statement sets it for the whole command.
  const wholeOverride = !overrideLockedRun && PS_OVERRIDE.test(command);
  if (overrideLockedRun && (PS_OVERRIDE.test(command) || rawOverride(command) || installs.some(({ segment }) => rawOverride(segment)))) {
    logGuardDecision('package-install-guard', input, 'warn', 'override-ignored: SKIP_PACKAGE_GUARD', { command });
  }
  const checked = installs.filter(({ segment }) => !wholeOverride && !checkOverride(segment));
  if (checked.length < installs.length) {
    logGuardDecision('package-install-guard', input, 'override', 'SKIP_PACKAGE_GUARD', { command });
  }
  if (checked.length === 0) {
    // A registry change persists: the next install, in another command, reads from it (G2). It counts when no install is left to check,
    // also when every install in the command is overridden: an override covers the segment it prefixes, not a registry change beside it.
    const persistent = !wholeOverride && !checkOverride(command)
      ? [...new Set(shell.dialects.flatMap((dialect) => persistentConfigMarkers(command, dialect)))]
      : [];
    if (persistent.length === 0) {
      outputContinue();
      return;
    }
    const decision = isUnattended(input) ? 'deny' : 'ask';
    logGuardDecision('package-install-guard', input, decision, 'persistent registry config', { command });
    outputDeny(`PACKAGE SECURITY: Registry or index change that persists for later installs: ${persistent.join(', ')}. The checks read the public PyPI or npm registry, not this one. ${OVERRIDE}`, decision);
    return;
  }

  const advisories: string[] = [];
  const asks: string[] = [];
  const faults = new Set<string>();
  const lookups = new Map<string, Lookup>();
  const deny = (reason: string): void => {
    logGuardDecision('package-install-guard', input, 'deny', reason.replace(/^PACKAGE SECURITY:\s*/, '').split(/\.\s/)[0], { command });
    outputDeny(reason);
  };
  // Every local verdict of every segment comes before the first request: a listed package never waits for a lookup.
  for (const { segment, cwd, tool } of checked) {
    const result = checkLocal(segment, cwd, tool);
    if (result.deny) return deny(result.deny);
    asks.push(...result.asks);
    result.faults?.forEach((f) => faults.add(f));
    advisories.push(...result.advisories);
    result.lookups?.forEach((l) => lookups.set(JSON.stringify([l.ecosystem, l.name, l.osvVersion, l.ageVersion]), l));
  }

  const wanted = [...lookups.values()];
  const results = await runLookups(wanted, DEADLINE_MS - process.uptime() * 1000);
  const networkDeny = results.find((r) => r.deny)?.deny;
  if (networkDeny) return deny(networkDeny);
  for (const result of results) {
    for (const ask of [result.osvAsk, result.ageAsk]) if (ask) asks.push(ask);
    for (const note of [result.osvNote, result.ageNote]) if (note) advisories.push(note);
  }
  const unchecked = [...new Set(wanted.filter((_, i) => results[i].unchecked).map((l) => l.shown))];
  if (unchecked.length > 0) {
    asks.push(`${NOT_CHECKED}: ${unchecked.join(', ')}. The OSV or registry lookup did not answer in time (the guard answers within ${DEADLINE_MS / 1000} seconds). Confirm, or install fewer packages in one command.`);
  }
  // One blocklist-unavailable ask for the whole command, however many packages or install segments it holds.
  if (faults.size > 0) asks.push(blocklistAsk([...faults]));

  // F11 repair: an index or config set anywhere in the command (an earlier export, $env:, npm config
  // set) applies to the install segment too. A segment-level ask already names an inline one.
  // A decoded -EncodedCommand payload is part of the command text here: its registry or index text counts too.
  const scanText = [command, ...shell.dialects.flatMap((dialect) => decodedTexts(command, dialect))].join('\n');
  const config = [...new Set([...indexConfigMarkers(scanText), ...shell.dialects.flatMap((dialect) => persistentConfigMarkers(command, dialect)), ...rawConfigMarkers(scanText)])];
  if (config.length > 0 && !asks.some((a) => a.startsWith('Custom package index'))) {
    asks.push(`Custom package index or config in the command: ${config.join(', ')}. The checks read the public PyPI or npm registry, not this index.`);
  }

  if (rcMarkers.length > 0) {
    asks.push(`Registry or index set in an rc file on disk: ${rcMarkers.join(', ')}. The checks read the public PyPI or npm registry, not this one.`);
  }

  // The checks could not vouch for part of the install: ask, or deny where no human can answer.
  if (asks.length > 0) {
    // The blocklist-unavailable ask follows overrideLocked, which also sees a headless run (CLAUDE_CODE_SESSION_ATTENDED=0) and a subagent
    // whose payload carries agent_id: where no person can answer, a missing blocklist must not leave a listed install to an ask.
    // A lookup that did not finish follows the same rule: an unchecked install is not left to an ask no one can answer.
    const cannotCheck = asks.some((a) => a.startsWith(BLOCKLIST_UNAVAILABLE) || a.startsWith(NOT_CHECKED));
    const decision = isUnattended(input) || (cannotCheck && overrideLockedRun) ? 'deny' : 'ask';
    logGuardDecision('package-install-guard', input, decision, asks[0].split(/\.\s/)[0], { command });
    outputDeny(`PACKAGE SECURITY: ${asks.join(' ')} ${OVERRIDE}`, decision);
    return;
  }

  // All checks passed
  if (advisories.length > 0) {
    outputAllowWithAdvisory(advisories.join('\n'));
  } else {
    outputAllowOk();
  }
}

// Only run main() when executed as the hook itself. Two gates: vitest sets VITEST=true when it
// imports this file, and a harness that bundles the file and imports installSegments has a different
// argv[1]. Without the second gate that import reads stdin and logs a crash row to the real log.
// The pattern accepts / and \ separators and the .mjs dist file, like heartbeat.ts.
if (!process.env.VITEST && /(^|[\\/])package-install-guard\.(mjs|js|ts)$/.test(process.argv[1] || '')) {
  main()
    .catch((err) => {
      // Fail-open: if the hook itself crashes, allow the command. Log the crash first.
      logGuardError('package-install-guard', err);
      outputContinue();
    })
    // An abandoned lookup keeps its socket open, and a hook that has answered but still runs at the limit is
    // cancelled like a silent one. Exit as soon as the answer is written.
    .finally(() => process.stdout.write('', () => process.exit(0)));
}
